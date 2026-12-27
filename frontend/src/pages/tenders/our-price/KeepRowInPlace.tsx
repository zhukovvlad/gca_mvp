import { Component, createRef, type ReactNode } from "react";

interface Props {
  /** Колонки таблицы сужены панелью: при смене все строки меняют высоту. */
  narrow: boolean;
  openLine: number | null;
  children: ReactNode;
}

interface Anchor {
  row: HTMLElement;
  /** Высота строки над верхом окна до перестроения; `null` — строки в окне не было. */
  top: number | null;
}

/** Кадров на то, чтобы браузер разложил пачки у окна и фокус вернулся на строку. */
const FRAMES = 5;

/**
 * При открытии и закрытии панели строка, о которой речь, остаётся на месте: высоты нераскрытых пачек браузер
 * знает лишь приблизительно, и без этого прокрутка показывала бы другое место списка. Классовый компонент —
 * положение строки нужно снять до перестроения.
 */
export class KeepRowInPlace extends Component<Props> {
  private readonly root = createRef<HTMLDivElement>();
  private frame = 0;

  getSnapshotBeforeUpdate(prev: Props): Anchor | null {
    if (prev.narrow === this.props.narrow) return null;
    const id = this.props.openLine ?? prev.openLine;
    const row = id === null ? null : this.root.current?.querySelector<HTMLElement>(`[data-line-open="${id}"]`);
    if (!row) return null;
    const { top, bottom } = row.getBoundingClientRect();
    return { row, top: bottom > 0 && top < window.innerHeight ? top : null };
  }

  componentDidUpdate(_prev: Props, _state: unknown, anchor: Anchor | null) {
    if (anchor === null) return;
    cancelAnimationFrame(this.frame);
    let left = FRAMES;
    const hold = () => {
      const { top, bottom } = anchor.row.getBoundingClientRect();
      if (anchor.top !== null) {
        if (Math.abs(top - anchor.top) > 1) window.scrollBy(0, top - anchor.top);
      } else if (document.activeElement === anchor.row && (bottom <= 0 || top >= window.innerHeight)) {
        anchor.row.scrollIntoView({ block: "center" });
      }
      if (--left > 0) this.frame = requestAnimationFrame(hold);
    };
    this.frame = requestAnimationFrame(hold);
  }

  componentWillUnmount() {
    cancelAnimationFrame(this.frame);
  }

  render() {
    return <div ref={this.root}>{this.props.children}</div>;
  }
}
