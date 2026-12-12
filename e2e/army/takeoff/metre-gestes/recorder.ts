// Installed only in the disposable browser, on a calibrated fictional sheet. The recorder listens
// to the two plan surfaces only. It never observes the keyboard, clipboard, forms or network.
export function installRecorder(show: boolean) {
  const layer = document.querySelector<HTMLElement>('[data-testid="annotations-feuille"]')!;
  const log = document.createElement("output");
  log.id = "army-plan-gestures";
  log.dataset.points = "[]";
  log.dataset.label = "[]";
  log.hidden = !show;
  log.style.cssText =
    "position:fixed;inset:auto 12px 45px auto;pointer-events:none;background:#103d39;color:white;padding:10px 14px;border-radius:10px;z-index:2147483647;font:15px system-ui";
  const pointer = document.createElement("div");
  pointer.hidden = !show;
  pointer.style.cssText = "position:fixed;pointer-events:none;z-index:2147483646;outline:2px solid #1485b6";
  document.body.append(log, pointer);
  const points: unknown[] = [];
  const banner = (message: string) => {
    log.textContent =
      "Plan fictif · " +
      (points.length < 5
        ? "Posez 5 sommets (" + points.length + "/5)"
        : layer.dataset.tool === "text"
          ? "Touchez la feuille pour placer la remarque"
          : "Vérification en cours…") +
      message;
  };
  banner("");
  if (show)
    document.addEventListener(
      "pointermove",
      (e) => {
        if (!layer.isConnected) return;
        const element = e.target instanceof Element ? e.target.closest("[data-annotation],button,[data-testid]") : null;
        if (!element) return;
        const { x, y, width, height } = element.getBoundingClientRect();
        pointer.style.left = x + "px";
        pointer.style.top = y + "px";
        pointer.style.width = width + "px";
        pointer.style.height = height + "px";
        const plan = element === layer || element.matches('[data-testid="mesures-main-surface"]');
        pointer.style.outlineColor = plan ? "#1485b6" : "#ba5421";
        banner(" · " + (plan ? "Plan" : (element.getAttribute("data-testid") ?? "Contrôle")));
      },
      true,
    );
  const pending = new Map<number, "points" | "label">();
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (
        !layer.isConnected ||
        !(e.target instanceof Element) ||
        e.button !== 0 ||
        !e.isPrimary ||
        (e.pointerType !== "pen" && e.pointerType !== "mouse")
      )
        return;
      if (e.target.closest('[data-testid="mesures-main-surface"]') && e.target.closest('[data-tool="trace"]')) {
        pending.set(e.pointerId, "points");
      } else if (layer.dataset.tool === "text" && layer.contains(e.target)) {
        pending.set(e.pointerId, "label");
      }
    },
    true,
  );
  document.addEventListener("pointercancel", (e) => pending.delete(e.pointerId), true);
  document.addEventListener(
    "pointerup",
    (e) => {
      const kind = pending.get(e.pointerId);
      pending.delete(e.pointerId);
      if (!kind || !layer.isConnected) return;
      const box = layer.getBoundingClientRect();
      const p = { x: (e.clientX - box.x) / box.width, y: (e.clientY - box.y) / box.height, by: e.pointerType };
      if (p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1) return;
      if (kind === "points" && points.length < 32) {
        points.push(p);
        log.dataset.points = JSON.stringify(points);
      } else if (kind === "label") {
        log.dataset.label = JSON.stringify([p]);
      }
      banner("");
    },
    true,
  );
  return true;
}
