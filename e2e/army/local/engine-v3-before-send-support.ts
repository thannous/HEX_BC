import { randomUUID } from "node:crypto";
import { expect } from "e2e";
import { PDFDocument } from "pdf-lib";
import { apiRequest } from "../critical/fixtures";
import { querySql } from "./calculation-gate-support";
import type { Ui, V3Draft } from "./engine-v3-editor-support";

function checkIds(...ids: string[]) {
  if (!ids.every(id => /^[a-f0-9-]{36}$/.test(id))) throw new Error("Identifiants de la pièce fictive invalides.");
}

export async function uploadPiece({ browser }: Ui, draft: V3Draft, kind: "cctp" | "dpgf", name: string, pages: string[]) {
  const { projectId, owner: { tenantId, userId } } = draft;
  const pdf = await PDFDocument.create();
  for (const text of pages) pdf.addPage().drawText(text);
  const documentId = await browser.evaluate(async ({ id, bytes, filename }) => {
    const body = new FormData();
    body.append("files", new Blob([new Uint8Array(bytes)], { type: "application/pdf" }), filename);
    const response = await fetch(`/api/affaires/${id}/intake/files`, { method: "POST", body });
    if (response.status !== 201) throw new Error("Dépôt de la pièce fictive refusé.");
    return (await response.json()).data.files[0].documentId as string;
  }, { id: projectId, bytes: Array.from(await pdf.save()), filename: name });
  checkIds(projectId, documentId, userId, tenantId);
  // Only on the disposable stack. The classification worker is disabled in this suite.
  const assigned = await querySql(`update public.affaire_intake_documents set document_kind='${kind}', classification_status='classified',
    confidence=1, issues=ARRAY[]::text[], classification_source='manual', classified_at=now(), manually_overridden_at=now()
    where id='${documentId}' and project_id='${projectId}' and tenant_id='${tenantId}'
    and created_by='${userId}' and upload_status='uploaded' returning id;`);
  expect(assigned).toContain(documentId);
  return documentId;
}

export async function manualMeasurement({ browser }: Ui, draft: V3Draft) {
  const { projectId, owner: { tenantId, userId } } = draft;
  checkIds(projectId, tenantId, userId);
  const add = await apiRequest(browser, "POST", `/api/affaires/${projectId}/takeoff/item-list/items`, {
    expected_revision: 0, intent_key: randomUUID(), label: "Robinet mural", expected_unit: "u",
  });
  expect(add.status).toBe(200);
  // An existing, retained site survey. Without plan readings the bulk entry command skips this item.
  const command = randomUUID();
  const [item] = await querySql(`begin;
    insert into public.takeoff_item_review_commands(id,tenant_id,project_id,intent_key,actor_id,gesture,command_sha256,outcome)
      values('${command}','${tenantId}','${projectId}',gen_random_uuid(),'${userId}','enter_quantity',repeat('a',64),'{}');
    insert into public.takeoff_item_entries(tenant_id,project_id,item_id,quantity,unit,category,included,revision,actor_id,entered_at,command_id)
      select tenant_id,project_id,item_id,13,'u','site_survey',true,1,'${userId}',now(),'${command}'
      from public.takeoff_list_revision_entries where tenant_id='${tenantId}' and project_id='${projectId}'
      and label='Robinet mural' and origin_kind='manual';
    select item_id from public.takeoff_item_entries where tenant_id='${tenantId}' and project_id='${projectId}'
      and command_id='${command}' and included and quantity=13 and unit='u';
    commit;`);
  checkIds(item);
  return item;
}

export async function importDpgf(ui: Ui, draft: V3Draft, index: "A" | "B", quantity: number) {
  const { projectId, owner: { tenantId, userId } } = draft;
  const filename = "DPGF-" + index + ".pdf";
  const documentId = await uploadPiece(ui, draft, "dpgf", filename, ["Robinet mural | u | " + quantity]);
  const id = randomUUID(), raw = randomUUID();
  // Reproduce the result of a validated import, with the exact source document on each row.
  await querySql(`begin;
    insert into public.dpgf_imports(id,tenant_id,project_id,user_id,filename,source_format,status,row_count,parse_mode)
      values ('${id}','${tenantId}','${projectId}','${userId}','${filename}','pdf','completed',1,'server');
    insert into public.dpgf_mappings(tenant_id,import_id,status,required_fields_present,column_mapping)
      values ('${tenantId}','${id}','validated',true,'{"Designation":"designation","Unite":"unit","Qte":"quantity"}');
    insert into public.dpgf_rows_raw(id,tenant_id,import_id,row_index,payload)
      values ('${raw}','${tenantId}','${id}',1,'{"_timax_provenance":{"source_document_id":"${documentId}",
        "source_page":1,"table_index":1,"source_file_name":"${filename}"}}');
    insert into public.dpgf_rows_mapped(tenant_id,import_id,raw_row_id,payload,status)
      values ('${tenantId}','${id}','${raw}','{"mapped_row":{"designation":"Robinet mural","unit":"u","quantity":${quantity}}}','mapped');
    commit;`);
  return { id, documentId, async invalidate() {
    const changed = await querySql(`update public.dpgf_mappings set status='draft' where tenant_id='${tenantId}'
      and import_id='${id}' and status='validated' returning import_id;`);
    expect(changed).toContain(id);
  } };
}
