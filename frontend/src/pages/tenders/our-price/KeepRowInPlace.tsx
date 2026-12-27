import { Component, createRef, type ReactNode } from "react";

interface Props {
  /** Колонки таблицы сужены панелью: при смене все строки меняют высоту. */
  narrow: boolean;
  openLine: number | null;
  children: ReactNode;
}

interface Anchor {
  row: HTMLElement | null;
  /** Высота строки над верхом окна, на которой её держать; `null` — строки в окне не было. */
  top: number | null;
  /** Панель открылась: таблица с панелью подводится под шапку. */
  opening: boolean;
}

/** Кадров на то, чтобы браузер разложил пачки у окна и фокус вернулся на строку. */
const FRAMES = 5;
/** Где кончается шапка приложения: тот же отступ, что у прилипшей панели (`top-16`). */
const UNDER_HEADER = 64;
/** Просвет под строкой у нижнего края окна. */
const EDGE = 12;

/** Низ всей строки таблицы: открывает её кнопка с названием, а подписи стоят ниже. */
const bottomOf = (row: HTMLElement) => (row.closest("tr") ?? row).getBoundingClientRect().bottom;

/**
 * Место строки при открытой панели, ближайшее к `top`, где она читается целиком: не под шапкой и не за нижним краем.
 * Не влезает в окно — видно её начало.
 */
function readable(row: HTMLElement, top: number): number {
  const height = bottomOf(row) - row.getBoundingClientRect().top;
  return Math.max(UNDER_HEADER, Math.min(top, window.innerHeight - height - EDGE));
}

function moveTo(row: HTMLElement, place: number) {
  const { top } = row.getBoundingClientRect();
  if (Math.abs(top - place) > 1) window.scrollBy(0, top - place);
}

/**
 * Прокрутка при открытии и закрытии панели. Открытая панель видна целиком: таблица, стоящая ниже, подводится под
 * шапку, иначе от панели видна была бы полоса у низа окна. Строка, о которой речь, остаётся на месте (при подводке —
 * сдвигается вместе с таблицей), хотя колонки сузились и строки над ней стали выше. Классовый компонент — положение
 * строки нужно снять до перестроения.
 */
export class KeepRowInPlace extends Component<Props> {
  private readonly root = createRef<HTMLDivElement>();
  private frame = 0;

  private rowOf(id: number | null): HTMLElement | null {
    return id === null ? null : (this.root.current?.querySelector<HTMLElement>(`[data-line-open="${id}"]`) ?? null);
  }

  /** Сколько таблице до места под шапкой; уже прокрученной — ноль. */
  private lift(): number {
    return Math.max(0, (this.root.current?.getBoundingClientRect().top ?? 0) - UNDER_HEADER);
  }

  componentDidMount() {
    // Экран открыли по ссылке на строку.
    const { narrow, openLine } = this.props;
    if (narrow) this.settle({ row: this.rowOf(openLine), top: null, opening: true });
  }

  getSnapshotBeforeUpdate(prev: Props): Anchor | null {
    if (prev.narrow === this.props.narrow) return null;
    const opening = this.props.narrow && prev.openLine === null;
    const row = this.rowOf(this.props.openLine ?? prev.openLine);
    if (row === null) return opening ? { row, top: null, opening } : null;
    const { top, bottom } = row.getBoundingClientRect();
    const visible = bottom > 0 && top < window.innerHeight;
    return { row, top: visible ? top - (opening ? this.lift() : 0) : null, opening };
  }

  componentDidUpdate(_prev: Props, _state: unknown, anchor: Anchor | null) {
    if (anchor !== null) this.settle(anchor);
  }

  private settle({ row, top: target, opening }: Anchor) {
    cancelAnimationFrame(this.frame);
    let left = FRAMES;
    const hold = () => {
      if (row !== null && target !== null) {
        moveTo(row, opening ? readable(row, target) : target);
      } else {
        const lift = opening ? this.lift() : 0;
        if (lift > 1) window.scrollBy(0, lift);
        if (row !== null && (opening || document.activeElement === row)) {
          const { top, bottom } = row.getBoundingClientRect();
          if (bottom <= 0 || top >= window.innerHeight) row.scrollIntoView({ block: "center" });
          if (opening) moveTo(row, readable(row, row.getBoundingClientRect().top));
        }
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
