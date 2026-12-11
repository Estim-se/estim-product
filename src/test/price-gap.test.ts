// Price gap (supabase/functions/_shared/price-gap.ts, flag PRICE_GAP_BOX): which channels it covers, which job items
// count as missing a price, the saved warning texts and the exact-name link to the price list.
import { describe, expect, it } from "vitest";
import {
  PRICE_GAP_PREFIX,
  matchCatalogByName,
  missingPriceItems,
  priceGapChannels,
  priceGapOn,
  priceGapWarnings,
} from "../../supabase/functions/_shared/price-gap";

const THREAD_CHANNELS = ["email", "wa", "sms", "form", "samtal", "whatsapp", "", null, undefined];

describe("priceGapChannels", () => {
  it("reads a comma-separated channel list", () => {
    expect([...priceGapChannels("email")]).toEqual(["email"]);
    expect([...priceGapChannels("whatsapp")]).toEqual(["whatsapp"]);
    expect([...priceGapChannels(" Email , WHATSAPP ")].sort()).toEqual(["email", "whatsapp"]);
    expect([...priceGapChannels("email,sms,form")]).toEqual(["email"]);
  });

  it("covers no channel when the flag is empty, unset or not a channel", () => {
    for (const value of [undefined, null, "", "  ", ",", "0", "1", "true", "all", "wa"]) {
      const channels = priceGapChannels(value);
      expect(channels.size).toBe(0);
      for (const thread of THREAD_CHANNELS) expect(priceGapOn(channels, thread)).toBe(false);
    }
  });
});

describe("priceGapOn", () => {
  it("maps the thread channel wa to whatsapp and email to email", () => {
    expect(priceGapOn(priceGapChannels("email"), "email")).toBe(true);
    expect(priceGapOn(priceGapChannels("whatsapp"), "wa")).toBe(true);
    expect(priceGapOn(priceGapChannels("email,whatsapp"), "wa")).toBe(true);
  });

  it("is off for WhatsApp threads while the list is only email", () => {
    expect(priceGapOn(priceGapChannels("email"), "wa")).toBe(false);
    expect(priceGapOn(priceGapChannels("whatsapp"), "email")).toBe(false);
  });

  it("is off for every other channel", () => {
    const both = priceGapChannels("email,whatsapp");
    for (const thread of ["sms", "form", "samtal", "whatsapp", "", null, undefined, 3]) expect(priceGapOn(both, thread)).toBe(false);
  });
});

describe("missingPriceItems", () => {
  const id = "0b0e7c1a-1111-4222-8333-444455556666";

  it("lists the items that are not linked to the price list", () => {
    expect(missingPriceItems({
      items: [
        { moment_id: id, moment_name: "Byte av eluttag", quantity: 4, unit: "st", not_in_price_list: false },
        { moment_id: null, moment_name: " Laddbox ", quantity: 1, unit: "st", not_in_price_list: true },
        { moment_name: "Jordfelsbrytare", quantity: 2, unit: "st" },
        { moment_id: "", moment_name: "Dimmer", quantity: 3, unit: "st" },
      ],
    })).toEqual([
      { name: "Laddbox", quantity: 1, unit: "st" },
      { name: "Jordfelsbrytare", quantity: 2, unit: "st" },
      { name: "Dimmer", quantity: 3, unit: "st" },
    ]);
  });

  it("does not count a linked item that still carries a stale not_in_price_list: true", () => {
    expect(missingPriceItems({
      items: [{ moment_id: id, moment_name: "Byte av eluttag", quantity: 4, unit: "st", not_in_price_list: true }],
    })).toEqual([]);
  });

  it("counts an unlinked item even when not_in_price_list is false or absent", () => {
    expect(missingPriceItems({ items: [{ moment_id: null, moment_name: "Laddbox", quantity: 1, unit: "st", not_in_price_list: false }] }))
      .toEqual([{ name: "Laddbox", quantity: 1, unit: "st" }]);
  });

  it("reads items only, never WhatsApp's unverified_items", () => {
    expect(missingPriceItems({
      items: [{ moment_id: id, moment_name: "Byte av eluttag", quantity: 1, unit: "st" }],
      unverified_items: ["Laddbox", "Dimmer"],
    })).toEqual([]);
  });

  it("gives nothing for a missing or malformed interpretation", () => {
    for (const value of [null, undefined, "x", 3, [], {}, { items: null }, { items: "Laddbox" }, { items: [null, "x", 3] }]) {
      expect(missingPriceItems(value)).toEqual([]);
    }
  });

  it("keeps the row when quantity or unit is malformed", () => {
    expect(missingPriceItems({ items: [{ moment_name: "Laddbox", quantity: "två", unit: null }] }))
      .toEqual([{ name: "Laddbox", quantity: 0, unit: "" }]);
  });
});

describe("priceGapWarnings", () => {
  it("writes one warning per item with the shared prefix", () => {
    expect(PRICE_GAP_PREFIX).toBe("Pris saknas: ");
    expect(priceGapWarnings([{ name: "Laddbox", quantity: 1, unit: "st" }, { name: "Dimmer", quantity: 3, unit: "st" }]))
      .toEqual(["Pris saknas: Laddbox", "Pris saknas: Dimmer"]);
    expect(priceGapWarnings([])).toEqual([]);
  });
});

describe("matchCatalogByName", () => {
  const catalog = [
    { id: "m-uttag", name: "Byte av eluttag" },
    { id: "m-ladd", name: "Installation  av Laddbox" },
  ];

  it("links an unlinked item whose name equals a moment's name, ignoring case and whitespace", () => {
    const items = [
      { moment_id: null, moment_name: "  byte AV   eluttag ", quantity: 2, unit: "st" },
      { moment_id: null, moment_name: "Installation av laddbox", quantity: 1, unit: "st" },
      { moment_id: null, moment_name: "Installation\tav\nLaddbox", quantity: 1, unit: "st" },
    ];
    expect(matchCatalogByName(items, catalog).map(i => i.moment_id)).toEqual(["m-uttag", "m-ladd", "m-ladd"]);
    // The item keeps its own name and values.
    expect(matchCatalogByName(items, catalog)[0]).toEqual({ ...items[0], moment_id: "m-uttag" });
  });

  it("leaves other items unchanged", () => {
    const items = [
      { moment_id: "m-other", moment_name: "Byte av eluttag", quantity: 1, unit: "st" },
      { moment_id: null, moment_name: "Byte av eluttag och dimmer", quantity: 1, unit: "st" },
      { moment_id: null, moment_name: "Byte eluttag", quantity: 1, unit: "st" },
      { moment_id: null, moment_name: "", quantity: 1, unit: "st" },
    ];
    const out = matchCatalogByName(items, catalog);
    expect(out).toEqual(items);
    out.forEach((item, n) => expect(item).toBe(items[n]));
  });

  it("does not link a name that two moments share", () => {
    const twice = [...catalog, { id: "m-uttag-2", name: "byte av ELUTTAG" }];
    expect(matchCatalogByName([{ moment_id: null, moment_name: "Byte av eluttag" }], twice)[0]?.moment_id).toBeNull();
  });

  it("a linked item is no longer missing a price", () => {
    const items = [{ moment_id: null, moment_name: "byte av eluttag", quantity: 2, unit: "st" }];
    expect(missingPriceItems({ items })).toHaveLength(1);
    expect(missingPriceItems({ items: matchCatalogByName(items, catalog) })).toEqual([]);
  });
});
