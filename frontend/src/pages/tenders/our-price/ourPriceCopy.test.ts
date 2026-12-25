import { describe, expect, it } from "vitest";

import { lumpFixture, lumpLineFixture, ourPriceLineFixture } from "@/test/fixtures";
import type { NearestParam, WorkRung } from "@/types/domain";

import { freshestCoverageNote, formatRatio, linesCount, offerSubtitle, progressCaption, roundSubtitle, priceBasisLabel,VAT_NET_LABEL, VAT_UNKNOWN_LABEL, inflationCaptionOf, KP_NOT_ADJUSTED_NOTE, groupLinesCaption, ratioNote, unitWarnContracts, unitWarnKp, isWaitingAdminLine, LINE_STATE_LABEL, lineStateLabel, periodRu, targetInactiveNote, WAITING_ADMIN_LABEL, workRungCaption, workRungLabel, analogsMore, COMPOSITE_NO_TARGET, EXPORT_SOURCE, TARGET_CARD, TARGET_MARK, targetSameContract, otherZonesLabel, zoneScopeMark, otherZonesWhy, ANY_ZONE_WHY, analogZoneBadge, zoneRequiredNote, zoneRequiredNoZonePrefix, refLinkTitle, refSections, refTruncated, FILTER_HINT, lumpCaption, lumpOverrideNote, lumpUnitGenitive, lumpWhy, NO_HISTORY_REASON_LABEL, TARGET_RESET_REASON, MARK_ACTION, MARK_DIALOG_TITLE, MARK_KIND_LABEL, MARK_CLEAR, markFormLabel, markScopeText, excludedPairLabel, excludedWouldBe, excludedTitle, excludedMovedOn, nearestWhy, sideText, BREAKDOWN_COPY } from "./ourPriceCopy";

describe("groupLinesCaption", () => {
  it.each([
    [1, "1 строка КП вместе"],
    [2, "2 строки КП вместе"],
    [5, "5 строк КП вместе"],
    [11, "11 строк КП вместе"],
    // 12–14 оканчиваются на 2–4, но это «строк»: исключение второго десятка у формы «строки».
    [12, "12 строк КП вместе"],
    [14, "14 строк КП вместе"],
    [111, "111 строк КП вместе"],
    [112, "112 строк КП вместе"],
    [21, "21 строка КП вместе"],
    [22, "22 строки КП вместе"],
  ])("%i", (n, expected) => {
    expect(groupLinesCaption(n)).toBe(expected);
  });
});

describe("formatRatio", () => {
  it("кратность — один знак после запятой, половина вверх", () => {
    expect(formatRatio("5.3333333333")).toBe("×5,3");
    expect(formatRatio("5.35")).toBe("×5,4");
    expect(formatRatio("5.34")).toBe("×5,3");
  });

  it("целая кратность остаётся целой", () => {
    expect(formatRatio("10")).toBe("×10");
  });

  it("малая кратность переворачивается: «в N раз меньше», а не «×0,0»", () => {
    expect(formatRatio("0.1999")).toBe("в 5 раз меньше");
    expect(formatRatio("0.4")).toBe("в 2,5 раз меньше");
    expect(formatRatio("0.0000769")).toBe("в 13 004 раз меньше");
    expect(formatRatio("0.0000769")).not.toContain("×");
  });

  it("нулевая кратность не переворачивается: деления на ноль нет", () => {
    expect(formatRatio("0")).toBe("×0");
  });

  it("кратность от единицы — прямая, граница обеими сторонами", () => {
    expect(formatRatio("1")).toBe("×1");
    expect(formatRatio("0.9")).toBe("в 1,1 раз меньше");
  });

  it("большая кратность — с разрядами; от ста — без дробной части, правило одно для обеих сторон", () => {
    expect(formatRatio("37610.4")).toBe("×37 610");
    expect(formatRatio("99.94")).toBe("×99,9");
    expect(formatRatio("99.96")).toBe("×100");
    expect(formatRatio("100.4")).toBe("×100");
    expect(formatRatio("0.01")).toBe("в 100 раз меньше");
  });
});

describe("подзаголовки экранов", () => {
  const parts = { heldOn: "2026-03-10", objectTitle: "Объект Т", area: "79692.37", rateClass: "2" };

  it("площадь — с разрядами и запятой, не сырая строка API", () => {
    expect(roundSubtitle(parts)).toBe("10.03.2026 · объект Объект Т · 79 692,37 м² · класс 2");
  });

  it("площадь с длинной дробью — не длиннее двух знаков, половина вверх", () => {
    expect(roundSubtitle({ ...parts, area: "79692.375" })).toContain("79 692,38 м²");
  });

  it("подзаголовок разбора начинается с «Этап N, дата», а не с подписи крошки", () => {
    expect(offerSubtitle(3, parts)).toBe("Этап 3, 10.03.2026 · объект Объект Т · 79 692,37 м² · класс 2");
    expect(offerSubtitle(3, { ...parts, heldOn: null, area: null })).toBe("Этап 3 · объект Объект Т · класс 2");
  });
});

describe("счётчики с разрядами", () => {
  it("число строк и прогресс разбора", () => {
    expect(linesCount(1831)).toBe("1 831 стр.");
    expect(linesCount(12)).toBe("12 стр.");
    expect(progressCaption(4572, 7324)).toBe("Каталог ещё разбирает строки КП: разобрано 4 572 из 7 324");
  });
});

describe("кратность в подписях", () => {
  it("подписи берут кратность с одним знаком", () => {
    expect(ratioNote("5.3333333333")).toContain("×5,3 ");
    expect(unitWarnKp("5.3333333333", "1 100,00")).toContain("в 5,3 раз");
    expect(unitWarnContracts(["37610.4", "0.0000769"])).toBe(
      "Наши договоры расходятся с остальными: ×37 610, в 13 004 раз меньше."
    );
  });

  it("малая кратность в заметке и в предупреждении о единицах читается без «×0,0»", () => {
    expect(ratioNote("0.0000769")).toBe("в 13 004 раз меньше остальных договоров — проверьте единицу учёта");
    expect(unitWarnKp("0.0000769", "1 100,00")).toBe(
      "Цена КП ниже медианы наших договоров (1 100,00) в 13 004 раз."
    );
  });
});

describe("inflationCaptionOf", () => {
  it("точка предложения заменяется пояснением про КП", () => {
    expect(inflationCaptionOf("Цены приведены к марту 2026 по ряду «Ряд А».")).toBe(
      `Цены приведены к марту 2026 по ряду «Ряд А»; ${KP_NOT_ADJUSTED_NOTE}`
    );
  });

  it("предложение без точки не теряет последний знак", () => {
    expect(inflationCaptionOf("Цены приведены")).toBe(`Цены приведены; ${KP_NOT_ADJUSTED_NOTE}`);
  });
});

describe("priceBasisLabel", () => {
  it("нетто — «без НДС», в любой паре", () => {
    expect(priceBasisLabel("net", null)).toBe(VAT_NET_LABEL);
    expect(priceBasisLabel("net", "22")).toBe(VAT_NET_LABEL);
  });

  it("в ставке КП — ставка и «договоры — по ставке КП»", () => {
    expect(priceBasisLabel("shown", "22.00")).toBe("с НДС 22 % (договоры — по ставке КП)");
  });

  it("в ставке КП без ставки: показано то, чего нет, — подпись «база НДС неизвестна», а не «без НДС»", () => {
    expect(priceBasisLabel("shown", null)).toBe(VAT_UNKNOWN_LABEL);
  });
});

describe("лестница аналогов: подписи", () => {
  it("подпись ступени работы: 1-2 по классу объекта, 3-4 с «другой класс»; 2 и 4 называют отпущенные параметры", () => {
    expect(workRungLabel({ no: 1, released: [], nearest: [], other_class: false })).toBe("тот же вариант");
    expect(workRungLabel({ no: 2, released: ["Марка W", "Толщина"], nearest: [], other_class: false })).toBe("без учёта: марка W, толщина");
    expect(workRungLabel({ no: 2, released: ["МАФ"], nearest: [], other_class: false })).toBe("без учёта: МАФ");
    expect(workRungLabel({ no: 3, released: [], nearest: [], other_class: true })).toBe("тот же вариант · другой класс");
    expect(workRungLabel({ no: 4, released: ["Марка W"], nearest: [], other_class: true })).toBe("без учёта: марка W · другой класс");
  });

  it("«N аналогов»: склонение 1, 2-4, 5, 11, 21", () => {
    const caption = (n: number) => workRungCaption({ work_rung: { no: 1, released: [], nearest: [], other_class: false, zone_scope: "own" }, analogs_count: n, contracts_count: 0 });
    expect(caption(1)).toBe("тот же вариант · 1 аналог");
    expect(caption(3)).toBe("тот же вариант · 3 аналога");
    expect(caption(5)).toBe("тот же вариант · 5 аналогов");
    expect(caption(11)).toBe("тот же вариант · 11 аналогов");
    expect(caption(21)).toBe("тот же вариант · 21 аналог");
  });

  it("строка без ступени подписи не имеет", () => {
    expect(workRungCaption({ work_rung: null, analogs_count: 0, contracts_count: 0 })).toBeNull();
  });

  it("причины no_history: no_family, no_params, no_zone_match с зоной; отдельный код — своя подпись", () => {
    const base = ourPriceLineFixture({ state: "no_history", zone: "underground" });
    expect(lineStateLabel({ ...base, no_history_reason: "no_family" })).toBe("в договорах нет работ этой семьи");
    expect(lineStateLabel({ ...base, no_history_reason: "no_params" })).toBe("нет аналога с этими параметрами");
    expect(lineStateLabel({ ...base, no_history_reason: "path_conflict" })).toBe(
      "нет аналога: параметры расходятся по разделам сметы"
    );
    expect(lineStateLabel({ ...base, no_history_reason: "no_zone_match" })).toBe("нет аналога в зоне «подземная часть»");
    expect(lineStateLabel({ ...base, no_history_reason: null })).toBe(LINE_STATE_LABEL.no_history);
  });

  it("no_zone: подпись состояния и «ждёт решения администратора» при флаге", () => {
    const base = ourPriceLineFixture({ state: "no_zone" });
    expect(lineStateLabel({ ...base, waiting_admin: false })).toBe(LINE_STATE_LABEL.no_zone);
    expect(lineStateLabel({ ...base, waiting_admin: true })).toBe(WAITING_ADMIN_LABEL);
    expect(isWaitingAdminLine({ ...base, waiting_admin: true })).toBe(true);
  });

  it("период ГГГГ-ММ → ММ.ГГГГ; пусто — прочерк", () => {
    expect(periodRu("2025-03")).toBe("03.2025");
    expect(periodRu(null)).toBe("—");
  });

  it("причины недействующего выбора цели: по тексту на каждый код ответа", () => {
    expect(targetInactiveNote("analog_unavailable")).toBe("Выбор не действует: аналога больше нет на ступени — цель: самая низкая");
    expect(targetInactiveNote("no_freshest")).toContain("самой свежей расценки больше нет");
    expect(targetInactiveNote(null)).toBe("Выбор не действует — цель: самая низкая");
  });
});

describe("тексты панели строки: сборная строка, карточки цели, источник числа", () => {
  const composite = { state: "no_history", no_history_reason: "composite", zone: null, composite_parameter: { id: 1, name: "Тип конструкции" } } as const;

  it("состояние composite называет параметр", () => {
    expect(lineStateLabel(ourPriceLineFixture(composite))).toBe("нет аналога: в строке несколько значений параметра «Тип конструкции»");
  });

  it("состояние composite без имени параметра не печатает «null»", () => {
    const text = lineStateLabel(ourPriceLineFixture({ ...composite, composite_parameter: null }));
    expect(text).toBe("нет аналога: в строке несколько значений параметра");
    expect(text).not.toContain("null");
  });

  it("«цели нет» называет параметр и объясняет причину", () => {
    const text = COMPOSITE_NO_TARGET("Тип конструкции");
    expect(text).toContain("Цели нет");
    expect(text).toContain("«Тип конструкции»");
  });

  it("«ещё N аналога из M»: склонение по N", () => {
    expect(analogsMore(1, 6)).toBe("ещё 1 аналог из 6");
    expect(analogsMore(3, 8)).toBe("ещё 3 аналога из 8");
    expect(analogsMore(5, 10)).toBe("ещё 5 аналогов из 10");
    expect(analogsMore(11, 16)).toBe("ещё 11 аналогов из 16");
  });

  it("подписи карточек цели и «тот же договор, что …»", () => {
    expect(TARGET_CARD.lowest).toBe("самая низкая");
    expect(TARGET_CARD.freshest).toBe("самая свежая");
    expect(TARGET_CARD.contractor).toBe("с этим подрядчиком");
    expect(targetSameContract(TARGET_CARD.freshest)).toBe("тот же договор, что «самая свежая»");
  });

  it("источник числа в файл: четыре формулировки", () => {
    expect(EXPORT_SOURCE.target("самая низкая")).toBe("наша расценка · цель: самая низкая");
    expect(EXPORT_SOURCE.agreedOverTarget).toBe("договорились · перекрывает цель");
    expect(EXPORT_SOURCE.agreedManual).toBe("договорились · вписано вручную");
    expect(EXPORT_SOURCE.nothing).toBe("в файл ничего не идёт");
  });

  it("метка цели в таблице строк: «с этим подрядчиком» названа", () => {
    expect(TARGET_MARK.contractor).toBe("цель: с этим подрядчиком");
  });

  it("причина сброса выбора «нет договора с этим подрядчиком» названа", () => {
    expect(targetInactiveNote("no_contractor")).toContain("Выбор не действует:");
  });
});

describe("подпись строки с другими зонами (спека справочных аналогов §2.5)", () => {
  const group = (zone: "underground" | "aboveground" | "territory" | "whole", lines: number, contracts: number) => ({
    zone,
    lines,
    contracts,
  });

  it("две зоны: первая с «есть в зоне», вторая через запятую, склонения 3 строки, 2 договора, 1 строка, 1 договор", () => {
    expect(otherZonesLabel("aboveground", [group("underground", 3, 2), group("territory", 1, 1)])).toBe(
      "нет аналога в зоне «Надземная» · есть в зоне «Подземная»: 3 строки, 2 договора, «Территория»: 1 строка, 1 договор"
    );
  });

  it.each([
    [1, 1, "1 строка, 1 договор"],
    [2, 2, "2 строки, 2 договора"],
    [5, 5, "5 строк, 5 договоров"],
    [21, 21, "21 строка, 21 договор"],
    [11, 12, "11 строк, 12 договоров"],
    [22, 24, "22 строки, 24 договора"],
  ])("склонение: %i строк, %i договоров", (lines, contracts, text) => {
    expect(otherZonesLabel("whole", [group("territory", lines, contracts)])).toBe(
      `нет аналога в зоне «Весь объект» · есть в зоне «Территория»: ${text}`
    );
  });

  it("групп нет — прежняя подпись", () => {
    expect(otherZonesLabel("underground", [])).toBe("нет аналога в зоне «подземная часть»");
    expect(otherZonesLabel(null, [])).toBe("нет аналога в зоне строки");
  });

  it("зона строки не определена, группы есть", () => {
    expect(otherZonesLabel(null, [group("territory", 2, 1)])).toBe(
      "нет аналога в зоне строки · есть в зоне «Территория»: 2 строки, 1 договор"
    );
  });

  it("lineStateLabel берёт other_zones только у no_zone_match", () => {
    const base = ourPriceLineFixture({
      state: "no_history",
      zone: "underground",
      other_zones: [group("territory", 3, 1)],
    });
    expect(lineStateLabel({ ...base, no_history_reason: "no_zone_match" })).toBe(
      "нет аналога в зоне «Подземная» · есть в зоне «Территория»: 3 строки, 1 договор"
    );
    expect(lineStateLabel({ ...base, no_history_reason: "no_params" })).toBe("нет аналога с этими параметрами");
  });
});

describe("тексты справочных блоков", () => {
  it("метка цели: справочная", () => {
    expect(TARGET_MARK.reference).toBe("цель: справочная");
  });

  it("разделы: 2, 5 и 21", () => {
    expect(refSections(2)).toBe("в 2 разделах:");
    expect(refSections(5)).toBe("в 5 разделах:");
    expect(refSections(21)).toBe("в 21 разделе:");
  });

  it("заголовок блока Г: постоянный без пересчёта строк — без числа", () => {
    expect(refLinkTitle({ title: "Щебень", unit: "т" }, "constant", null)).toBe("Справочно: Щебень · т · пересчёт постоянный");
  });

  it("предел поиска назван числом", () => {
    expect(refTruncated(50)).toBe("показаны первые 50, уточните запрос");
  });
});

describe("зона как предпочтение: подписи (спека §5)", () => {
  it("метка области: own — нет, other — «другая зона», any — «зона не определена»", () => {
    expect(zoneScopeMark("own")).toBeNull();
    expect(zoneScopeMark("other")).toBe("другая зона");
    expect(zoneScopeMark("any")).toBe("зона не определена");
  });

  it("подпись под вилкой: к ступени добавляется метка области", () => {
    const rung = (zone_scope: "own" | "other" | "any") => ({
      work_rung: { no: 1 as const, released: [], nearest: [], other_class: false, zone_scope },
      analogs_count: 3,
      contracts_count: 0,
    });
    expect(workRungCaption(rung("own"))).toBe("тот же вариант · 3 аналога");
    expect(workRungCaption(rung("other"))).toBe("тот же вариант · 3 аналога · другая зона");
    expect(workRungCaption(rung("any"))).toBe("тот же вариант · 3 аналога · зона не определена");
  });

  it("workRungLabel не меняется от области (им подписаны группы справки А)", () => {
    const rung: WorkRung = { no: 1, released: [], nearest: [], other_class: false, zone_scope: "other" };
    expect(workRungLabel(rung)).toBe("тот же вариант");
  });

  it("пояснение «other»: одна зона, две зоны, порядок SECTION_ZONES, строки без зоны последними", () => {
    expect(otherZonesWhy("underground", [{ zone: "aboveground" }, { zone: "aboveground" }])).toBe(
      "В зоне «Подземная часть» аналогов нет — взяты из зоны «Надземная часть» (2)."
    );
    expect(otherZonesWhy("underground", [{ zone: "whole" }, { zone: "aboveground" }, { zone: "aboveground" }])).toBe(
      "В зоне «Подземная часть» аналогов нет — взяты из зон «Надземная часть» (2) и «Весь объект» (1)."
    );
    expect(otherZonesWhy("underground", [{ zone: null }, { zone: null }, { zone: null }])).toBe(
      "В зоне «Подземная часть» аналогов нет — взяты из строк без зоны (3)."
    );
    expect(otherZonesWhy("underground", [{ zone: "aboveground" }, { zone: null }])).toBe(
      "В зоне «Подземная часть» аналогов нет — взяты из зоны «Надземная часть» (1) и строк без зоны (1)."
    );
    expect(otherZonesWhy("whole", [{ zone: "territory" }, { zone: "underground" }, { zone: null }])).toBe(
      "В зоне «Весь объект» аналогов нет — взяты из зон «Подземная часть» (1), «Территория» (1) и строк без зоны (1)."
    );
  });

  it("пояснение «any» — литерал спеки", () => {
    expect(ANY_ZONE_WHY).toBe("Зона раздела не определена — аналоги из всех зон. Когда зону выберут, сравнение пересчитается.");
  });

  it("метка зоны аналога", () => {
    expect(analogZoneBadge("aboveground")).toBe("зона: Надземная");
    expect(analogZoneBadge("whole")).toBe("зона: Весь объект");
    expect(analogZoneBadge(null)).toBe("зона: не определена");
  });

  it("тексты семьи с флажком", () => {
    expect(zoneRequiredNote("Двери")).toBe(
      "У семьи «Двери» зона обязательна: аналоги из других зон не берутся в сравнение. Они ниже — для справки."
    );
    expect(zoneRequiredNoZonePrefix("Двери")).toBe("У семьи «Двери» зона обязательна. ");
  });
});

describe("строка, похожая на комплект (спека комплектов §8)", () => {
  const NB = " ";
  const author = { id: 7, email: "admin@example.test" };

  it("состояние названо «Похоже на комплект», строка показывает это название, а плитка «не разобраны» называет такие строки", () => {
    expect(LINE_STATE_LABEL.lump_sum).toBe("Похоже на комплект");
    expect(lineStateLabel(lumpLineFixture())).toBe("Похоже на комплект");
    expect(FILTER_HINT.not_comparable).toContain("похожие на комплект");
  });

  describe("lumpCaption", () => {
    it("кратность — целые с разделителем разрядов", () => {
      expect(lumpCaption(lumpFixture({ ratio: "16989.1234" }))).toBe(`цена в 16${NB}989 раз выше обычной ставки семьи`);
      expect(lumpCaption(lumpFixture({ ratio: "2361.5" }))).toBe(`цена в 2${NB}362 раз выше обычной ставки семьи`);
    });

    it("ставки нет — «обычной ставки нет», а не кратность", () => {
      const caption = lumpCaption(lumpFixture({ typical: null, typical_lines: 0, ratio: null }));
      expect(caption).toBe("обычной ставки нет");
      expect(caption).not.toContain("раз");
    });
  });

  describe("lumpWhy", () => {
    it("ставка есть: цифры правила и родительный падеж единицы", () => {
      expect(lumpWhy(lumpFixture(), "net")).toBe(
        `В смете: 1 м2 × 69${NB}259${NB}002,83${NB}₽ без НДС. Обычная ставка семьи «Монтаж воздуховодов вентиляции» — 4${NB}077,00${NB}₽ за м2 ` +
          `(медиана 5 строк с настоящим объёмом). Цена строки выше в 16${NB}989 раз: похоже на цену комплекта, а не квадратного метра. ` +
          "Со ставками договоров её не сравнить."
      );
    });

    it("в виде «с НДС» цены берутся показанные и подписаны ставкой КП", () => {
      const text = lumpWhy(lumpFixture(), "shown", "22.00");
      expect(text).toContain(`× 84${NB}495${NB}983,45${NB}₽ с НДС 22 %.`);
      expect(text).toContain(`— 4${NB}974,00${NB}₽ за м2`);
    });

    it("«с НДС» без ставки КП — цены нетто с подписью «без НДС», а не показанные без подписи", () => {
      const text = lumpWhy(lumpFixture(), "shown", null);
      expect(text).toContain(`× 69${NB}259${NB}002,83${NB}₽ без НДС.`);
      expect(text).not.toContain("с НДС");
    });

    it("число строк пула — в родительном падеже после «медиана»", () => {
      expect(lumpWhy(lumpFixture({ typical_lines: 3 }), "net")).toContain("медиана 3 строк с настоящим объёмом");
      expect(lumpWhy(lumpFixture({ typical_lines: 21 }), "net")).toContain("медиана 21 строки с настоящим объёмом");
      expect(lumpWhy(lumpFixture({ typical_lines: 11 }), "net")).toContain("медиана 11 строк с настоящим объёмом");
    });

    it("ставки нет: текст без цифр ставки и кратности", () => {
      const text = lumpWhy(lumpFixture({ typical: null, typical_lines: 0, ratio: null, unit: "шт", family: "Выключатель" }), "net");
      expect(text).toBe(
        `В смете: 1 шт × 69${NB}259${NB}002,83${NB}₽. Обычной ставки у семьи «Выключатель» в этой единице нет ` +
          "(строк с настоящим объёмом меньше трёх), а одна шт за такую цену — похоже на комплект."
      );
    });

    it("поправка «это комплект» при rule = false: кто и когда, и что правило считает ставкой", () => {
      const lump = lumpFixture({
        rule: false,
        is_lump: true,
        override: { verdict: "lump", set_by: author, set_at: "2026-11-22T09:30:00+00:00" },
      });
      expect(lumpWhy(lump, "net")).toBe("Поправлено вручную: admin@example.test, 22.11.2026. Правило считает строку ставкой.");
    });

    it("поправка «это комплект» при rule = true остаётся пояснением правила, а не поправки", () => {
      const lump = lumpFixture({ override: { verdict: "lump", set_by: author, set_at: "2026-11-22T09:30:00+00:00" } });
      expect(lumpWhy(lump, "net")).toContain("Цена строки выше в");
    });
  });

  describe("lumpUnitGenitive", () => {
    it.each([
      ["м", "метра"],
      ["м2", "квадратного метра"],
      ["м²", "квадратного метра"],
      ["м3", "кубического метра"],
      ["т", "тонны"],
      ["кг", "килограмма"],
    ])("%s", (unit, expected) => {
      expect(lumpUnitGenitive(unit)).toBe(expected);
    });

    it("немерная единица не склоняется — «ставки за {единица}»", () => {
      expect(lumpUnitGenitive("шт")).toBe("ставки за шт");
    });
  });

  describe("lumpOverrideNote", () => {
    it("с поправкой — «поправлено вручную: {email}, {дата}»", () => {
      const lump = lumpFixture({ override: { verdict: "rate", set_by: author, set_at: "2026-11-22T09:30:00+00:00" } });
      expect(lumpOverrideNote(lump)).toBe("поправлено вручную: admin@example.test, 22.11.2026");
    });

    it("без поправки подписи нет", () => {
      expect(lumpOverrideNote(lumpFixture())).toBeNull();
    });
  });
});

describe("отметки «не аналог»: тексты", () => {
  it("причина excluded: подпись строки и причина сброса цели", () => {
    expect(NO_HISTORY_REASON_LABEL.excluded).toBe("Аналоги исключены вручную");
    expect(TARGET_RESET_REASON.excluded).toBe("строка исключена из аналогов");
    expect(targetInactiveNote("excluded")).toBe("Выбор не действует: строка исключена из аналогов — цель: самая низкая");
    expect(lineStateLabel(ourPriceLineFixture({ state: "no_history", no_history_reason: "excluded" }))).toBe(
      "Аналоги исключены вручную"
    );
  });

  it("окна: название, область действия, метки отметок, кнопки «Снять»", () => {
    expect(MARK_ACTION).toEqual({
      tender: "Не аналог в этом тендере…",
      price_error: "Ошибка в цене — не аналог нигде…",
    });
    expect(MARK_DIALOG_TITLE.price_error).toBe("Ошибка в цене — не аналог нигде");
    expect(MARK_KIND_LABEL).toEqual({
      price_error: "ошибка в цене · во всех тендерах",
      tender: "не аналог в этом тендере",
    });
    expect(MARK_CLEAR).toEqual({ tender: "Снять в этом тендере", price_error: "Снять во всех тендерах…" });
    expect(markFormLabel("Двутавр", "т")).toBe("«Двутавр», т");
    expect(markFormLabel("Двутавр", null)).toBe("«Двутавр»");
    expect(markScopeText("tender", { title: "Монтаж", objectTitle: "TOP" }, markFormLabel("Двутавр", "т"), 6)).toBe(
      "Строка «Монтаж» договора TOP не будет аналогом для строки формы «Двутавр», т у всех участников и во всех этапах тендера 6. В других тендерах она остаётся аналогом."
    );
  });

  it("пары: подпись, метка «был бы на ступени», пояснение «ушёл дальше»", () => {
    expect(excludedPairLabel({ rung: 4, zone_scope: "other" })).toBe("ступень 4 · другие зоны");
    expect(excludedWouldBe({ rung: 4, zone_scope: "own" })).toBe("был бы на ступени 4 · своя зона");
    expect(excludedTitle(3)).toBe("Исключены (3)");
    expect(
      excludedMovedOn({ rung: 4, zone_scope: "other" }, [
        { step: { rung: 4, zone_scope: "own" }, count: 1 },
        { step: { rung: 2, zone_scope: "own" }, count: 2 },
      ])
    ).toBe(
      "Ступень 4, другие зоны: на ступени 4 своей зоны аналоги исключены вручную (1); на ступени 2 своей зоны аналоги исключены вручную (2)"
    );
  });
});

const nearestParam = (over: Partial<NearestParam> = {}): NearestParam => ({
  name: "Класс бетона по прочности",
  kp_value: "B35",
  values: ["B40"],
  kp_contracts: 0,
  direction: "up",
  without_value: false,
  after: [],
  ...over,
});

describe("А14: подпись ступени с ближайшими значениями", () => {
  const rung = (over: Partial<Pick<WorkRung, "no" | "released" | "nearest" | "other_class">>) => ({
    no: 2 as const,
    released: [] as string[],
    nearest: [] as NearestParam[],
    other_class: false,
    ...over,
  });

  it("ступень 4: ближайшие со стрелками и диапазоном, затем «другой класс»", () => {
    const label = workRungLabel(
      rung({
        no: 4,
        other_class: true,
        nearest: [
          nearestParam({ values: ["B40"], direction: "up" }),
          nearestParam({ name: "Марка по водонепроницаемости", kp_value: "W10", values: ["W8", "W12"], direction: "down" }),
        ],
      })
    );
    expect(label).toBe("ближайшее: класс бетона по прочности B40 ↑, марка по водонепроницаемости W8–W12 ↓ · другой класс");
  });

  it("«и без значения» стоит перед стрелкой; «both» — ↕; без направления стрелки нет", () => {
    expect(workRungLabel(rung({ nearest: [nearestParam({ values: ["B40"], without_value: true, direction: "up" })] }))).toBe(
      "ближайшее: класс бетона по прочности B40 и без значения ↑"
    );
    expect(workRungLabel(rung({ nearest: [nearestParam({ direction: "both" })] }))).toBe(
      "ближайшее: класс бетона по прочности B40 ↕"
    );
    expect(workRungLabel(rung({ nearest: [nearestParam({ direction: null })] }))).toBe(
      "ближайшее: класс бетона по прочности B40"
    );
  });

  it("nearest и released вместе: «ближайшее: … · без учёта: …»", () => {
    expect(workRungLabel(rung({ released: ["Толщина"], nearest: [nearestParam()] }))).toBe(
      "ближайшее: класс бетона по прочности B40 ↑ · без учёта: толщина"
    );
  });

  it("оба пусты на ступени 2 и 4 — «те же значения параметров»", () => {
    expect(workRungLabel(rung({}))).toBe("те же значения параметров");
    expect(workRungLabel(rung({ no: 4, other_class: true }))).toBe("те же значения параметров · другой класс");
  });

  it("ступени 1 и 3 — «тот же вариант»", () => {
    expect(workRungLabel(rung({ no: 1 }))).toBe("тот же вариант");
    expect(workRungLabel(rung({ no: 3, other_class: true }))).toBe("тот же вариант · другой класс");
  });
});

describe("А14: подпись под вилкой с договорами", () => {
  const line = (nearest: NearestParam[], analogs: number, contracts: number) => ({
    work_rung: { no: 2 as const, released: [], nearest, other_class: false, zone_scope: "own" as const },
    analogs_count: analogs,
    contracts_count: contracts,
  });

  it("при непустом nearest — «N аналогов в M договорах», склонение договоров", () => {
    const np = [nearestParam()];
    expect(workRungCaption(line(np, 10, 3))).toBe("ближайшее: класс бетона по прочности B40 ↑ · 10 аналогов в 3 договорах");
    expect(workRungCaption(line(np, 1, 1))).toBe("ближайшее: класс бетона по прочности B40 ↑ · 1 аналог в 1 договоре");
    expect(workRungCaption(line(np, 2, 2))).toContain("2 аналога в 2 договорах");
    expect(workRungCaption(line(np, 25, 21))).toContain("25 аналогов в 21 договоре");
  });

  it("при пустом nearest — прежнее «N аналогов»", () => {
    expect(workRungCaption(line([], 10, 3))).toBe("те же значения параметров · 10 аналогов");
  });
});

describe("А14: nearestWhy", () => {
  it("пустой список — null", () => {
    expect(nearestWhy([])).toBeNull();
  });

  it("kp_contracts = 0: «на этой ступени нет — взято …, выше, чем в КП»", () => {
    expect(nearestWhy([nearestParam()])).toBe(
      "Класс бетона по прочности B35 на этой ступени нет — взято B40, выше, чем в КП. Цены аналогов не пересчитаны."
    );
  });

  it("kp_contracts = 2 с after: «после отбора по …, только в 2 договорах, добавлено W8»", () => {
    const text = nearestWhy([
      nearestParam({
        name: "Марка по водонепроницаемости",
        kp_value: "W12",
        values: ["W12", "W8"],
        kp_contracts: 2,
        direction: "down",
        after: ["Класс бетона по прочности"],
      }),
    ]);
    expect(text).toBe(
      "Марка по водонепроницаемости W12 на этой ступени после отбора по параметру «класс бетона по прочности» — только в 2 договорах, добавлено W8, ниже, чем в КП. Цены аналогов не пересчитаны."
    );
  });

  it("два имени в after — «по параметрам «a», «b»»", () => {
    const text = nearestWhy([
      nearestParam({ name: "Марка", kp_value: "W12", values: ["W8"], kp_contracts: 2, after: ["Класс бетона по прочности", "Толщина"] }),
    ]);
    expect(text).toContain("после отбора по параметрам «класс бетона по прочности», «толщина» — только в 2 договорах");
  });

  it("kp_contracts = 1 — «в 1 договоре»", () => {
    expect(nearestWhy([nearestParam({ values: ["B35", "B40"], kp_contracts: 1 })])).toContain("— только в 1 договоре, добавлено B40");
  });

  it("without_value: «добавлено W8 и строки без значения» / «добавлено строки без значения»", () => {
    expect(nearestWhy([nearestParam({ values: ["B35", "B40"], kp_contracts: 2, without_value: true })])).toContain(
      "добавлено B40 и строки без значения"
    );
    expect(nearestWhy([nearestParam({ values: ["B35"], kp_contracts: 2, without_value: true, direction: null })])).toContain(
      "добавлено строки без значения"
    );
  });

  it("направление both — «выше и ниже, чем в КП»; без направления сдвига нет", () => {
    expect(nearestWhy([nearestParam({ direction: "both" })])).toContain("взято B40, выше и ниже, чем в КП.");
    expect(nearestWhy([nearestParam({ direction: null })])).toContain("взято B40. Цены");
  });

  it("несколько параметров — по предложению на каждый, одна финальная фраза; «в истории» нет", () => {
    const text = nearestWhy([nearestParam(), nearestParam({ name: "Толщина", kp_value: "100", values: ["120"] })]) ?? "";
    expect(text.match(/Цены аналогов не пересчитаны\./g)).toHaveLength(1);
    expect(text).toContain("Толщина 100 на этой ступени нет");
    expect(text).not.toContain("в истории");
  });
});

describe("А14: sideText", () => {
  it("выше / ниже, чем в КП", () => {
    expect(sideText("up")).toBe("выше, чем в КП");
    expect(sideText("down")).toBe("ниже, чем в КП");
  });
});

describe("А13: BREAKDOWN_COPY дословно", () => {
  it("заголовки, части, группы, подписи, плашки, действия, «что делать»", () => {
    const c = BREAKDOWN_COPY;
    expect(c.stripTitle).toBe("Что система сравнила и что нет");
    expect(c.stripTotal("1 000 ₽")).toBe("Сумма КП 1 000 ₽");
    expect(c.parts).toEqual({
      compared: "Система сравнила",
      cannot: "Пока не умеет сравнить",
      ask: "Спросить подрядчика",
      unit_mismatch: "Разные единицы",
      outside: "Доп. работы — вне строк разбора",
    });
    expect(c.shareOfKp(25)).toBe("25,0 % суммы КП");
    expect(c.shareOfKp(33.333)).toBe("33,3 % суммы КП");
    expect(c.shareOfKp(0.05)).toBe("<0,1 % суммы КП");
    expect(c.shareOfTile(25)).toBe("25,0 % плитки");
    expect(c.shareOfTile(33.333)).toBe("33,3 % плитки");
    expect(c.shareOfTile(0.05)).toBe("<0,1 % плитки");
    expect(c.listSuffix).toEqual({ flat: "по убыванию суммы", tree: "по семьям, сначала дорогие" });
    expect(c.columns).toEqual({ title: "Наименование", unit: "Ед.", quantity: "Кол-во", total: "Сумма" });
    expect(c.caption).toEqual({ prefix: "= ", join: " + " });
    expect(c.noVariantLabel).toBe("—");
    expect(c.groupsShort).toEqual({
      waiting: "ждёт разбора",
      catalog: "каталог",
      contractor: "подрядчик",
      object: "данные объекта",
      no_analog: "аналога нет",
    });
    expect(c.groupsTitle).toBe("Почему не с чем сравнить");
    expect(c.groups).toEqual({
      waiting: "Ждёт разбора в каталоге",
      catalog: "Каталог может поправить",
      contractor: "Вопрос подрядчику",
      object: "Данные объекта",
      no_analog: "Аналога честно нет",
    });
    expect(c.mover).toEqual({
      waiting: "Сдвигает: администратор каталога",
      catalog: "Сдвигает: администратор каталога",
      contractor: "Сдвигает: менеджер тендера",
      object: "Сдвигает: заполнение карточки объекта",
      no_analog: "Никто сейчас: нужен новый договор",
    });
    expect(c.plaque).toEqual({
      zero_total: "Доли не показываются: сумма КП равна нулю.",
      negative: "Доли не показываются: есть отрицательные суммы.",
      tile: "Доли не показываются: сумма плитки не положительна.",
    });
    expect(c.noShare).toBe("без доли");
    expect(c.actions).toEqual({
      openQueue: "Открыть в очереди",
      inCatalog: "В каталоге",
      contractorComment: "комментарий подрядчику — в панели строки",
      fillArea: "заполнить площадь в карточке объекта",
    });
    expect(c.listHint).toBe("Нажмите строку — откроется её панель");
    expect(c.nodes).toEqual({ noFamily: "семья не назначена", noVariant: "вариант не определён" });
    expect(c.showMore).toBe("Показать ещё");
    expect(c.todo).toEqual({
      no_variant: "разобрать семью и вариант в очереди каталога",
      in_progress: "дождаться разбора или открыть очередь",
      no_zone: "решить зону раздела",
      "no_history:no_params": "добавить значение параметра в каталог семьи или разобрать строку",
      "no_history:composite": "разобрать сборную строку по значениям параметра",
      "no_history:path_conflict": "свести параметры по разделам сметы",
      lump_sum: "спросить подрядчика ставку вместо комплекта",
      no_price: "нет цены или количества — спросить подрядчика",
      unknown_vat_base: "уточнить у подрядчика базу НДС",
      no_area: "заполнить площадь объекта",
      not_by_area: "такие работы на м² здания не оцениваются",
      "no_history:no_family": "нужен новый договор",
      "no_history:no_zone_match": "нужен новый договор",
      "no_history:none": "нужен новый договор",
      "no_history:excluded": "аналоги исключены вручную — вернуть их можно в панели строки",
    });
  });
});

/**
 * Подпись покрытия самых свежих по таблице спеки §2.12: «null — не 0». Четыре случая: пусто, нет датированных,
 * часть, все (то же — у блока «Из чего состоит КП» и карточки участника).
 */
describe("покрытие самых свежих расценок (§2.12): функция подписи", () => {
  const CASES = [
    { name: "нет сравнимых строк: подписи нет", totals: { comparable_lines: 0, freshest_lines: 0 }, note: null },
    {
      name: "сравнимые есть, датированных нет: «нет датированных расценок»",
      totals: { comparable_lines: 4, freshest_lines: 0 },
      note: "у сравнимых строк нет датированных расценок",
    },
    { name: "часть: «по 3 из 4 строк»", totals: { comparable_lines: 4, freshest_lines: 3 }, note: "по 3 из 4 строк" },
    { name: "все: подписи нет", totals: { comparable_lines: 4, freshest_lines: 4 }, note: null },
  ] as const;

  it.each(CASES)("функция подписи: $name", ({ totals, note }) => {
    expect(freshestCoverageNote(totals)).toBe(note);
  });
});
