import type { Window } from "happy-dom";
import { act } from "react";

export async function makeWorkspaceSampleReady(win: Window, container: HTMLElement): Promise<void> {
  const mode = container.querySelector('select[aria-label="Calculation mode"]') as unknown as HTMLSelectElement;
  await act(async () => {
    mode.value = "wholeDollar";
    mode.dispatchEvent(new win.Event("change", { bubbles: true }) as unknown as Event);
  });
  const clickButton = (text: string) => [...container.querySelectorAll("button")].find((btn) => btn.textContent?.trim() === text)?.click();
  await act(async () => clickButton("2. Review"));
  for (let attempt = 0; attempt < 50 && !container.querySelector('[data-testid="review-section-dependents"]'); attempt += 1) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  }
  await act(async () => clickButton("Confirm no federal dependents"));
}
