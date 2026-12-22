import { onTestFinished, vi } from "vitest";

// jsdom はレイアウトを持たず scrollIntoView も無いので差し替え、テストが終わったら戻す。
// scrollIntoView は呼ばれた要素と引数を記録し、scrollTops にはいちばん下へ送った(scrollTop に書いた)値が残る
export function stubScroll() {
  const scrollIntoView = vi.fn<(this: Element, options?: ScrollIntoViewOptions) => void>();
  const scrollTops: number[] = [];
  const stubs: Record<string, PropertyDescriptor> = {
    scrollIntoView: { value: scrollIntoView },
    scrollHeight: { get: () => 1000 },
    scrollTop: { get: () => 0, set: (v: number) => scrollTops.push(v) },
  };
  for (const [name, stub] of Object.entries(stubs)) {
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name);
    Object.defineProperty(HTMLElement.prototype, name, { ...stub, configurable: true });
    onTestFinished(() => {
      if (original) Object.defineProperty(HTMLElement.prototype, name, original);
      else Reflect.deleteProperty(HTMLElement.prototype, name);
    });
  }
  return { scrollIntoView, scrollTops };
}
