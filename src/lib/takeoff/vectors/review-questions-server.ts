import "server-only";

import { z } from "zod";

import { mapSupabaseError } from "@/lib/http/api-response";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import { getAuthenticatedTakeoffContext, getTakeoffJobDetailByIdOrThrow, type AuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import { assertTakeoffOperatorActionRole, parseWithSchema } from "@/lib/takeoff/server-helpers";
import { getVectorReviewPermissions } from "@/lib/takeoff/vector-review-permissions-server";
import { isAirNetwork, type NetworkCode } from "@/lib/takeoff/trade-keys";
import { isGrey } from "@/lib/takeoff/vectors/colors";
import { questionListSchema, type QuestionList } from "@/lib/takeoff/vectors/question-sheet";
import { agreed, offeredNetworks, officeQuestions, signSentences, type OfficeQuestion, type ReviewAnswer } from "@/lib/takeoff/vectors/review-questions";
import {
  ASIDE_PENS, questionStrokesSchema, reviewAnswerCommandSchema, reviewAnswerSchema,
  type QuestionPageStrokes, type ReviewQuestionsView,
} from "@/lib/takeoff/vectors/review-questions-contracts";
import { USER_CORRESPONDENCE_LIMITS } from "@/lib/takeoff/vectors/user-correspondence";
import { pluralCount } from "@/lib/text/plural";

// « Qu'est-ce que ces traits ? » on a job (review-questions.ts): the questions the worker sorted on each of its sheets
// (question-sheet.ts), joined by document, less what members already answered; and their answer, on all the sheets of a
// question at once.
// - Answers belong to the plan file's pages, not to the reading: they are the ones « Couleur du réseau » lists
//   (user-correspondence-server.ts), with « pas du tuyau » beside them, and the next reading takes them. An answer changes
//   no length, no line and no estimate of this job.
// - The questions are joined first and the answers taken out next: a title block is known by the sheets that repeat it.
// - Any reader of the job reads them, through RLS. The affaire's engineer or an administrator answers; the database checks
//   the role, the company, the sheets and what the member saw again under lock (answer_takeoff_vector_question).

const jobIdSchema = z.uuid();
const pageIdSchema = z.uuid();
const parseJobId = (raw: string) => parseWithSchema(jobIdSchema, raw, "Identifiant du métré invalide.").toLowerCase();

const SENTENCES = {
  unread: "Impossible de lire les questions du métré.",
  refused: "Seul un ingénieur de l’affaire ou un administrateur répond à ces questions, sur un métré terminé.",
  reload: "Ces feuilles ont changé depuis.",
  changed: "Un autre membre a répondu entre-temps.",
} as const;
const framedSentence = (count: number) => `Même trait écarté sur ${pluralCount(count, "autre feuille", "autres feuilles")} : cadre ou cartouche`;
const existingSentence = (networks: readonly NetworkCode[]) => `Même couleur qu’un réseau ${networks.length > 0 ? `${new Intl.ListFormat("fr", { type: "disjunction" }).format(new Set(networks))} ` : ""}existant ou hors lot`;
const conflict = (jobId: string, message: string) => new TakeoffError({ status: 409, code: TakeoffErrorCode.CONFLICT, jobId, message, retryable: false });

type Sheet = { id: string; plan_file_id: string; file: string | null; page: number; list: QuestionList | null };
type Said = { sheet: Sheet; group: string; answer: ReviewAnswer; at: string };
type Targets = ReviewQuestionsView["questions"][number]["targets"];
type Choices = ReviewQuestionsView["questions"][number]["choices"];
/** One pen of one sheet. */
const at = (sheet: string, group: string) => `${sheet}|${group}`;

/** The job's sheets whose plan file is still there, in reading order: an answer belongs to the plan, not to the reading.
 * None on a database that does not keep their questions yet. */
async function readSheets(context: AuthenticatedTakeoffContext, jobId: string): Promise<Sheet[]> {
  const { data, error } = await readAllRows(() => context.supabase.from("takeoff_vector_pages")
    .select("id,plan_file_id,source_file_name,source_page,version:questions->version,list:questions->list", { count: "exact" })
    .eq("tenant_id", context.tenantId).eq("job_id", jobId));
  if (error?.code === "42703") return [];
  if (error) throw mapSupabaseError(error, SENTENCES.unread);
  const files = await readAllRowsInChunks([...new Set((data ?? []).flatMap((row) => row.plan_file_id ?? []))], (ids) => context.supabase.from("plan_files")
    .select("id", { count: "exact" }).eq("tenant_id", context.tenantId).in("id", ids));
  if (files.error) throw mapSupabaseError(files.error, SENTENCES.unread);
  const there = new Set((files.data ?? []).map((file) => file.id));
  return (data ?? []).flatMap(({ id, plan_file_id, source_file_name: file, source_page: page, version, list }) => (plan_file_id === null || !there.has(plan_file_id) ? []
    : [{ id, plan_file_id, file, page, list: (version === 1 && questionListSchema.safeParse(list).data) || null }]))
    .sort((left, right) => (left.file ?? "").localeCompare(right.file ?? "", "fr", { numeric: true })
      || left.plan_file_id.localeCompare(right.plan_file_id) || left.page - right.page);
}

/** What members say now of these sheets' pens, whichever reading or screen they said it on. */
async function readSaid(context: AuthenticatedTakeoffContext, sheets: readonly Sheet[]): Promise<Map<string, Said>> {
  const files = [...new Set(sheets.map((sheet) => sheet.plan_file_id))], sheetAt = new Map(sheets.map((sheet) => [at(sheet.plan_file_id, String(sheet.page)), sheet]));
  const [networks, dismissals] = await Promise.all([
    readAllRowsInChunks(files, (ids) => context.supabase.from("takeoff_vector_correspondences")
      .select("id,plan_file_id,source_page,group_id,created_at,network", { count: "exact" })
      .eq("tenant_id", context.tenantId).in("plan_file_id", ids).is("removed_at", null)),
    readAllRowsInChunks(files, (ids) => context.supabase.from("takeoff_vector_dismissals")
      .select("id,plan_file_id,source_page,group_id,created_at", { count: "exact" })
      .eq("tenant_id", context.tenantId).in("plan_file_id", ids).is("removed_at", null)),
  ]);
  // A database without « pas du tuyau » yet still gives the networks.
  const error = networks.error ?? (["42P01", "PGRST205"].includes(dismissals.error?.code ?? "") ? null : dismissals.error);
  if (error) throw mapSupabaseError(error, SENTENCES.unread);
  const rows = [...(networks.data ?? []), ...(dismissals.data ?? []).map((row) => ({ ...row, network: "autre" }))];
  return new Map(rows.flatMap((row) => {
    const sheet = sheetAt.get(at(row.plan_file_id, String(row.source_page))), answer = reviewAnswerSchema.safeParse(row.network);
    return sheet && answer.success ? [[at(sheet.id, row.group_id), { sheet, group: row.group_id, answer: answer.data, at: row.created_at }]] : [];
  }));
}

/** A pen no sheet describes (answered on a sheet read before): what its own name says. */
function namedPen(group: string) {
  const [, color, width, dash] = /^c:([^|]*)\|w:([\d.]+)\|d:(.*)$/.exec(group) ?? [];
  return { colors: color ? [color] : [], width: Number(width ?? 0), dash: dash || null, layer: null };
}

/** The one network these name, if any. */
function namedIn(networks: readonly NetworkCode[]) {
  const named = agreed(networks);
  return named && !isAirNetwork(named) ? { named } : {};
}

function questionsView(sheets: readonly Sheet[], said: ReadonlyMap<string, Said>, canAnswer: boolean): ReviewQuestionsView {
  const pens = new Map(sheets.flatMap(({ id, list }) => (list?.pens ?? []).map((pen) => [at(id, pen.id), pen] as const)));
  const drawn = (targets: Targets) => {
    const id = at(targets[0].page, targets[0].groups[0]), pen = pens.get(id);
    return { id, pen: pen ? { colors: pen.colors, width: pen.width, dash: pen.dash, layer: pen.layer } : namedPen(targets[0].groups[0]), targets };
  };
  /** The convention of the question that asks each pen: one answer for several widths is one line of « Répondues ». */
  const askedAs = new Map<string, string>(), conventionOf = (sheet: Sheet, group: string) => askedAs.get(at(sheet.id, group)) ?? pens.get(at(sheet.id, group))?.convention ?? group;
  const ink = (targets: Targets) => targets.reduce((sum, { page, groups }) => sum + groups.reduce((own, group) => own + (pens.get(at(page, group))?.length_pt ?? 0), 0), 0);

  // Each with its rank among all documents, the highest first.
  const questions: Array<[number, ReviewQuestionsView["questions"][number]]> = [], aside: Array<[number, ReviewQuestionsView["aside"][number]]> = [];
  const ranked = <Item>(items: Array<[number, Item]>) => items.sort(([left], [right]) => right - left).map(([, item]) => item);
  for (const file of new Set(sheets.map((sheet) => sheet.plan_file_id))) {
    const own = sheets.filter((sheet) => sheet.plan_file_id === file), idOf = new Map(own.map(({ page, id }) => [page, id]));
    const office = officeQuestions(own.flatMap(({ page, list }) => (list ? [{ page, questions: list.questions, aside: list.aside, pens: list.pens }] : [])));
    // What the document already reads, the longest first.
    const read = new Map<string, number>();
    for (const { list } of own) for (const [network, length] of Object.entries(list?.read ?? {})) read.set(network, (read.get(network) ?? 0) + length);
    const known = ([...read.keys()] as NetworkCode[]).sort((left, right) => read.get(right)! - read.get(left)!);
    const offered = (hinted: readonly NetworkCode[]) => offeredNetworks(hinted, known) as Choices;
    const targetsOf = (on: OfficeQuestion["sheets"]): Targets => on.map(({ page, ids }) => ({ page: idOf.get(page)!, groups: ids }));
    const keep = (targets: Targets, wanted: (answer: ReviewAnswer | undefined) => boolean): Targets => targets.flatMap(({ page, groups }) => {
      const left = groups.filter((group) => wanted(said.get(at(page, group))?.answer));
      return left.length > 0 ? [{ page, groups: left }] : [];
    });
    const open = (targets: Targets) => keep(targets, (answer) => answer === undefined);
    const coloursOf = ({ page, groups }: Targets[number]) => groups.flatMap((group) => pens.get(at(page, group))?.colors ?? []).filter((color) => !isGrey(color));
    // What the plan says nobody has to lay, and no member counted. A pen of its colour may be the rest of it; a layer says what its own is.
    // Not where the sheet also reads that network as one to lay: a colour is often a network's, and its dashes say the existing.
    const readOn = new Map(own.map(({ id, list }) => [id, list?.read ?? {}]));
    const there = office.aside.flatMap(({ existing, sheets: on }) => (existing ? keep(targetsOf(on), (answer) => answer === undefined || answer === "autre") : [])
      .flatMap((target) => (existing!.some((network) => readOn.get(target.page)?.[network]) ? [] : [{ page: target.page, networks: existing!, colours: coloursOf(target) }])));
    for (const { sheets: on, convention, proposal, shared, probable_pt, framed } of office.questions) {
      const every = targetsOf(on), targets = open(every);
      for (const { page, groups } of every) for (const group of groups) askedAs.set(at(page, group), convention);
      // Ranked by what an answer still frees: a sheet left out of an answer is not the first question again.
      if (targets.length === 0) continue;
      const evidence = signSentences(proposal?.evidence ?? []).map(({ text, pages }) => ({ text, pages: pages.map((page) => idOf.get(page)!) }));
      const entry = drawn(targets), colours = new Set(entry.pen.layer === null ? targets.flatMap(coloursOf) : []), alike = there.filter((pen) => pen.colours.some((color) => colours.has(color)));
      if (alike.length > 0) evidence.push({ text: existingSentence(alike.flatMap(({ networks }) => networks)), pages: own.flatMap(({ id }) => (alike.some(({ page }) => page === id) ? [id] : [])) });
      if (framed > 0) evidence.push({ text: framedSentence(framed), pages: targets.map(({ page }) => page) });
      questions.push([probable_pt * (ink(targets) / Math.max(ink(every), 1)), { ...entry, evidence, choices: offered(proposal?.choices ?? []), shared,
        ...namedIn((proposal?.evidence ?? []).flatMap(({ kind, network }) => (kind === "status" && network ? [network] : []))) }]);
    }
    for (const { sheets: on, reason, answerable, length_pt, existing } of office.aside) {
      const targets = open(targetsOf(on));
      if (targets.length > 0) aside.push([length_pt, { ...drawn(targets), reason, answerable, choices: offered(existing ?? []),
        ...(existing && { existing: true as const, ...namedIn(existing) }) }]);
    }
  }

  const answered = new Map<string, { answer: ReviewAnswer; counted: boolean; waits: boolean; at: string; targets: Targets }>();
  for (const { sheet, group, answer, at: when } of said.values()) {
    const key = [sheet.plan_file_id, answer, conventionOf(sheet, group)].join("|"), counted = sheet.list?.counted[group] === answer;
    const same = answered.get(key) ?? { answer, counted: true, waits: false, at: when, targets: [] };
    answered.set(key, same);
    same.counted &&= counted;
    // A sheet read before its answers were told cannot say it waits for one.
    same.waits ||= sheet.list !== null && !counted;
    if (when > same.at) same.at = when;
    const known = same.targets.find(({ page }) => page === sheet.id);
    if (known) known.groups.push(group);
    else same.targets.push({ page: sheet.id, groups: [group] });
  }
  // The conventions this reading was measured with, taken back since.
  const convention = (sheet: Sheet, group: string) => [sheet.plan_file_id, conventionOf(sheet, group)].join("|");
  const takenBack = new Set(sheets.flatMap((sheet) => Object.keys(sheet.list?.counted ?? {}).flatMap((group) => (said.has(at(sheet.id, group)) ? [] : [convention(sheet, group)]))));
  const listed: typeof aside = [];
  let room = ASIDE_PENS, unlisted = 0;
  for (const entry of aside.sort(([left], [right]) => right - left)) {
    const count = entry[1].targets.reduce((sum, { groups }) => sum + groups.length, 0);
    if (count > room) unlisted += count;
    else { room -= count; listed.push(entry); }
  }
  const order = new Map(sheets.map(({ id }, rank) => [id, rank]));
  return {
    can_answer: canAnswer,
    sheets: sheets.map(({ id, file, page, list }) => ({ id, file, page, sorted: list !== null })),
    questions: ranked(questions),
    answered: [...answered.values()].sort((left, right) => right.at.localeCompare(left.at)).map(({ answer, counted, targets }) => ({
      ...drawn(targets.sort((left, right) => order.get(left.page)! - order.get(right.page)!)), answer: answer as ReviewQuestionsView["answered"][number]["answer"], counted })),
    aside: listed.map(([, entry]) => entry),
    left_out: sheets.reduce((sum, { list }) => sum + (list?.left_out ?? 0), unlisted),
    waiting: takenBack.size + [...answered.values()].filter(({ waits }) => waits).length,
  };
}

/** The job as its questions need it: its sheets, and whether this member may answer. */
async function readJob(context: AuthenticatedTakeoffContext, jobId: string) {
  const job = await getTakeoffJobDetailByIdOrThrow({ supabase: context.supabase, tenantId: context.tenantId, jobId });
  const [sheets, permissions] = await Promise.all([readSheets(context, jobId),
    // An estimate already made from the job does not close its questions: they are for the next reading.
    getVectorReviewPermissions(context, { ...job, status: job.status === "applied" ? "completed" : job.status })]);
  return { sheets, canAnswer: sheets.length > 0 && permissions.canValidatePipeTrace };
}

export async function readReviewQuestions(rawJobId: string): Promise<ReviewQuestionsView> {
  const jobId = parseJobId(rawJobId), context = await getAuthenticatedTakeoffContext();
  const { sheets, canAnswer } = await readJob(context, jobId);
  return questionsView(sheets, await readSaid(context, sheets), canAnswer);
}

/** The strokes of one sheet's pens: its questions, what it sets aside and what was answered before its reading. */
export async function readQuestionStrokes(rawJobId: string, rawPageId: string): Promise<QuestionPageStrokes> {
  const jobId = parseJobId(rawJobId), pageId = parseWithSchema(pageIdSchema, rawPageId, "Identifiant de page invalide.").toLowerCase();
  const context = await getAuthenticatedTakeoffContext();
  const { data, error } = await context.supabase.from("takeoff_vector_pages").select("version:questions->version,strokes:questions->strokes")
    .eq("tenant_id", context.tenantId).eq("job_id", jobId).eq("id", pageId).maybeSingle();
  if (error) throw mapSupabaseError(error, SENTENCES.unread);
  if (!data) throw new TakeoffError({ status: 404, code: TakeoffErrorCode.NOT_FOUND, jobId, message: "Page du métré introuvable.", retryable: false });
  return { strokes: (data.version === 1 && questionStrokesSchema.safeParse(data.strokes).data) || {} };
}

/** Whether a member said something of each of these pens once, taken back since: an answer the sheet asks no more is put back. */
async function onceSaid(context: AuthenticatedTakeoffContext, sheets: readonly Sheet[], pens: ReadonlyArray<{ page: string; group: string }>) {
  const byId = new Map(sheets.map((sheet) => [sheet.id, sheet])), wanted = pens.map(({ page, group }) => ({ sheet: byId.get(page), group }));
  const files = [...new Set(wanted.flatMap(({ sheet }) => sheet?.plan_file_id ?? []))], pages = [...new Set(wanted.flatMap(({ sheet }) => sheet?.page ?? []))];
  const rows = await Promise.all((["takeoff_vector_correspondences", "takeoff_vector_dismissals"] as const).map((view) => readAllRowsInChunks(files, (ids) => context.supabase.from(view)
    .select("id,plan_file_id,source_page,group_id", { count: "exact" }).eq("tenant_id", context.tenantId).in("plan_file_id", ids).in("source_page", pages))));
  for (const { error } of rows) if (error) throw mapSupabaseError(error, SENTENCES.unread);
  const known = new Set(rows.flatMap(({ data }) => data ?? []).map((row) => [row.plan_file_id, row.source_page, row.group_id].join("|")));
  return wanted.every(({ sheet, group }) => sheet !== undefined && known.has([sheet.plan_file_id, sheet.page, group].join("|")));
}

export async function answerReviewQuestion(rawJobId: string, input: unknown): Promise<ReviewQuestionsView> {
  const jobId = parseJobId(rawJobId), { answer, seen, targets } = parseWithSchema(reviewAnswerCommandSchema, input, "Choisissez un réseau, ou « Ne pas compter ».");
  const context = await getAuthenticatedTakeoffContext();
  assertTakeoffOperatorActionRole(context.tenantRole);
  const { sheets, canAnswer } = await readJob(context, jobId);
  if (!canAnswer) throw conflict(jobId, SENTENCES.refused);
  // Only what a sheet asks or sets aside takes an answer, or what has or had one: a pen answered long ago may be asked no more.
  const said = await readSaid(context, sheets), asked = new Set(sheets.flatMap(({ id, list }) => (list
    ? [...list.questions.flatMap(({ ids }) => ids), ...list.aside.flatMap((pen) => (pen.answerable ? [pen.id] : []))].map((pen) => at(id, pen)) : [])));
  const others = targets.flatMap(({ page, groups }) => groups.flatMap((group) => (asked.has(at(page, group)) || said.has(at(page, group)) ? [] : [{ page, group }])));
  if (others.length > 0 && !(await onceSaid(context, sheets, others))) throw conflict(jobId, SENTENCES.reload);

  const { data, error } = await createServiceRoleClient().rpc("answer_takeoff_vector_question",
    { p_tenant: context.tenantId, p_job: jobId, p_actor: context.userId, p_answer: answer, p_seen: seen, p_targets: targets });
  if (error?.message === "TAKEOFF_VECTOR_QUESTION_RELOAD") throw conflict(jobId, SENTENCES.reload);
  if (error?.message === "TAKEOFF_VECTOR_QUESTION_CHANGED") throw conflict(jobId, SENTENCES.changed);
  if (error?.message === "TAKEOFF_VECTOR_CORRESPONDENCE_LIMIT") {
    const full = sheets.find(({ id }) => id === error.details);
    throw conflict(jobId, `Trop de réponses sur ${full ? `la page ${full.page} de « ${full.file ?? "ce plan"} »` : "une feuille"} : ${
      USER_CORRESPONDENCE_LIMITS.perPage.toLocaleString("fr-FR")} traits ${answer === "autre" ? "à ne pas compter" : "associés à un réseau"} au plus. Rien n’a été enregistré.`);
  }
  if (error) throw mapSupabaseError(error, "Impossible d’enregistrer la réponse.");
  if (!data) throw conflict(jobId, SENTENCES.refused);
  return questionsView(sheets, await readSaid(context, sheets), canAnswer);
}
