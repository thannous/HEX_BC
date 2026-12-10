import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { itemDetailEndZones } from "./ItemDetailEndColumn";
import styles from "./item-detail.module.css";

// The line tying the row chosen in « Liste des postes » to « Poste sélectionné », from 64rem. Written before the fix: the
// list closed (the default), each drawing wrote `hidden` again, the block's observer took it for a change and asked for
// another drawing, a frame after a frame while the screen stood still.

afterEach(() => vi.restoreAllMocks());

describe("itemDetailEndZones", () => {
  it("draws the line once, then asks for no frame while nothing in the block changes", async () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => frames.push(callback));
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
    render(<>{itemDetailEndZones({
      postes: <section key="postes" className={styles.postesWindow} hidden />,
      poste: <section key="poste" className={styles.posteWindow} />,
      shown: true, tabs: [],
    })}</>);
    expect(frames).toHaveLength(1);
    for (let turn = 0; turn < 3; turn += 1) {
      await act(async () => {
        frames.splice(0).forEach((draw) => draw(0));
        await Promise.resolve();
      });
    }
    expect(frames).toHaveLength(0);
  });
});
