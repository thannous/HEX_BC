import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { desktopReadTools } from "@/lib/webmcp/desktop-tools";
import { pageOf, type Topic } from "@/lib/estimates/review/contract";
import { ReviewDialog } from "./ReviewDialog";
import { ReviewTools } from "./ReviewTools";

const request = vi.hoisted(() => vi.fn());
vi.mock("@/app/dashboard/_actions/estimate-review", () => ({ readDraftReview:request }));
const scope = { projectId:"affaire", versionId:"version", token:"2026-12-01T10:00:00Z" };
const lineId = "00000000-0000-4000-8000-000000000001";
const props = {...scope, lines:[{id:lineId,title:"Vanne fictive"}], close:vi.fn(), focus:vi.fn(), settings:vi.fn(), prepare:vi.fn()};
function answer(theme:Topic) {
  return {report:pageOf({cards:[{titre:"Vanne", constat:"Vérifier la pose", niveau:"controle", ligne:"a"}],notes:[]},
    {theme},scope.versionId,scope.token,"EUR","a".repeat(64))};
}
afterEach(() => {
  cleanup(); vi.clearAllMocks();
  Reflect.deleteProperty(document,"modelContext");
  window.history.replaceState(null,"","/");
});
it("permet de revenir à une ligne et de préparer une décision uniquement après sélection", async () => {
  request.mockResolvedValueOnce(answer("risques")).mockResolvedValueOnce(answer("decision"));
  render(<ReviewDialog {...props}/>);
  fireEvent.click(await screen.findByText("Lancer le contrôle"));
  fireEvent.click(await screen.findByText("Voir la ligne"));
  expect(props.focus).toHaveBeenCalledWith("a");
  fireEvent.click(screen.getByRole("tab",{name:/Dossier et achats/}));
  fireEvent.change(await screen.findByLabelText("Contrôle à effectuer"),{target:{value:"decision"}});
  fireEvent.change(screen.getByLabelText(/Nouvelle quantité/),{target:{value:"3,5"}});
  fireEvent.change(screen.getByLabelText(/Ligne à simuler/),{target:{value:lineId}});
  fireEvent.change(screen.getByLabelText("Décision à examiner"),{target:{value:"Pose seule"}});
  fireEvent.click(screen.getByText("Lancer le contrôle"));
  expect(await screen.findByText("Vanne")).toBeTruthy();
  expect(request).toHaveBeenLastCalledWith(expect.objectContaining({query:expect.objectContaining({ligne:lineId,quantite:3.5})}));
  expect(screen.queryByText(/Proposer la décision/)).toBeNull();
  fireEvent.click(screen.getByLabelText("Retenir pour la revue"));
  fireEvent.click(screen.getByText(/Proposer la décision/));
  expect(props.prepare).toHaveBeenCalledWith("Pose seule");
  expect(props.settings).not.toHaveBeenCalled();
});
it("oublie une lecture en cours au changement de phase et masque les mesures au pont UI SDK", async () => {
  const {promise,resolve} = Promise.withResolvers<ReturnType<typeof answer>>();
  request.mockReturnValueOnce(promise);
  render(<ReviewDialog {...props}/>);
  fireEvent.click(await screen.findByText("Lancer le contrôle"));
  fireEvent.click(screen.getByRole("tab",{name:/Métré et réseaux/}));
  fireEvent.change(await screen.findByLabelText("Contrôle à effectuer"),{target:{value:"detail"}});
  resolve(answer("risques"));
  expect((await screen.findByLabelText("Pose du tube (h/m)")).closest("[data-agent-hidden]")).toBeTruthy();
  expect(screen.queryByText("Vanne")).toBeNull();
});
it("conserve l'appairage au changement de jeton mais invalide la lecture, même si le navigateur ferme sa découverte", async () => {
  const ready = vi.fn(() => { throw new Error("trop tard"); });
  const registerTool = vi.fn(async () => {});
  Object.defineProperty(document,"modelContext",{configurable:true,value:{registerTool,waitForToolsUntil:ready}});
  window.history.replaceState(null,"","/dashboard/estimates/version/edit");
  const {promise,resolve} = Promise.withResolvers<ReturnType<typeof answer>>();
  request.mockReturnValueOnce(promise);
  const view = render(<ReviewTools {...scope}/>);
  const tool = desktopReadTools().find(t => t.name === "analyser_brouillon")!;
  const ctx = {signal:new AbortController().signal};
  await expect(tool.execute({theme:"detail"},ctx)).resolves.toHaveProperty("erreur");
  expect(request).not.toHaveBeenCalled();
  const result = tool.execute({theme:"risques"},ctx);
  view.rerender(<ReviewTools {...scope} token={null}/>);
  resolve(answer("risques"));
  await expect(result).resolves.toHaveProperty("erreur");
  await expect(tool.execute({theme:"risques"},ctx)).resolves.toHaveProperty("erreur");
  view.rerender(<ReviewTools {...scope}/>);
  expect(desktopReadTools()).toContain(tool);
  expect(registerTool).toHaveBeenCalledTimes(1);
  expect(ready).toHaveBeenCalledTimes(1);
  request.mockResolvedValueOnce(answer("risques"));
  await expect(tool.execute({theme:"risques"},ctx)).resolves.toMatchObject({total:1});
  view.unmount();
  await waitFor(() => expect(desktopReadTools()).not.toContain(tool));
  await expect(tool.execute({theme:"risques"},ctx)).resolves.toHaveProperty("erreur");
});
