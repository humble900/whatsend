import test from "node:test";
import assert from "node:assert/strict";
import {
  matchesPhoneSearch,
  normalizeSearchPhone,
  parsePhoneSearch,
} from "../src/lib/phone-search";

test("parsePhoneSearch distinguishes international + prefix queries from local digits and names", () => {
  assert.deepEqual(parsePhoneSearch("+1"), {
    query: "+1",
    lower: "+1",
    digits: "1",
    startsWithPlus: true,
    isPhoneQuery: true,
  });

  assert.deepEqual(parsePhoneSearch(" +1 (415) 555 "), {
    query: "+1 (415) 555",
    lower: "+1 (415) 555",
    digits: "1415555",
    startsWithPlus: true,
    isPhoneQuery: true,
  });

  assert.deepEqual(parsePhoneSearch("555-123"), {
    query: "555-123",
    lower: "555-123",
    digits: "555123",
    startsWithPlus: false,
    isPhoneQuery: true,
  });

  assert.equal(parsePhoneSearch("+").isPhoneQuery, true);
  assert.equal(parsePhoneSearch("+").digits, "");
  assert.equal(parsePhoneSearch("Alice").isPhoneQuery, false);
  assert.equal(parsePhoneSearch("VIP 1").isPhoneQuery, false);
});

test("normalizeSearchPhone strips JID domain and formatting while excluding group JIDs", () => {
  assert.equal(normalizeSearchPhone("14155551234@s.whatsapp.net"), "14155551234");
  assert.equal(normalizeSearchPhone("+1 (415) 555-1234"), "14155551234");
  assert.equal(normalizeSearchPhone("120363012345678901@g.us"), "");
  assert.equal(normalizeSearchPhone(null), "");
});

test("matchesPhoneSearch narrows progressively as user types +1 country prefix or partial digits", () => {
  const records = [
    { id: "alice", phone: "14155551234@s.whatsapp.net", name: "Alice" },
    { id: "bob", phone: "12125559999@s.whatsapp.net", name: "Bob" },
    { id: "dan", phone: "2348012345678@s.whatsapp.net", name: "Dan" }, // contains '1' in middle
    { id: "grp", phone: "1203630123456@g.us", name: "Sales Group" },
  ];

  const find = (q: string) =>
    records
      .filter((r) => matchesPhoneSearch(q, { phone: r.phone, names: [r.name] }))
      .map((r) => r.id);

  assert.deepEqual(find("+"), ["alice", "bob", "dan"]);
  assert.deepEqual(find("+1"), ["alice", "bob"]);
  assert.deepEqual(find("+14"), ["alice"]);
  assert.deepEqual(find("+1 (415) 55"), ["alice"]);
  assert.deepEqual(find("555"), ["alice", "bob"]);
  assert.deepEqual(find("5551"), ["alice"]);
  assert.deepEqual(find("8012"), ["dan"]);
  assert.deepEqual(find("whatsapp"), []);
  assert.deepEqual(find("net"), []);
  assert.deepEqual(find("Sales"), ["grp"]);
});
