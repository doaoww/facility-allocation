"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { interpretRequest } = require("../server/aiAssistant");
const options = { equipment: [{ id: 1, name: "Projector" }], buildings: ["A"] };
const parsed = { intent: "room_search", answer: "", date: "2027-02-12", from: "14:00", to: "15:30", capacity: 30, equipment: ["1"], building: "A", purpose: "", clarification: "" };
const mock = value => async (url, init) => {
  assert.equal(url, "https://api.openai.com/v1/responses");
  assert.equal(JSON.parse(init.body).store, false);
  return { ok: true, json: async () => ({ output: [{ content: [{ type: "output_text", text: JSON.stringify(value) }] }] }) };
};
test("assistant extracts a request with known equipment", async () => {
  assert.deepEqual(await interpretRequest("room for 30", options, "valid", { key: "test", fetch: mock(parsed) }), parsed);
});
test("assistant answers a general question without asking for room booking details", async () => {
  const answer = { ...parsed, intent: "general", answer: "2 + 2 = 4", date: "", from: "", to: "", capacity: 0, equipment: [], building: "", purpose: "" };
  assert.deepEqual(await interpretRequest("2+2", options, "general", { key: "test", fetch: mock(answer) }), answer);
});
test("assistant resolves equipment names and case-insensitive building names to catalogue values", async () => {
  const value = { ...parsed, equipment: [" projector "], building: "a" };
  assert.deepEqual(await interpretRequest("room with projector in building A", options, "aliases", { key: "test", fetch: mock(value) }), parsed);
});
test("assistant preserves clarification instead of searching with missing details", async () => {
  const value = { ...parsed, date: "", clarification: "What date?" };
  assert.equal((await interpretRequest("room", options, "clarify", { key: "test", fetch: mock(value) })).clarification, "What date?");
});
test("assistant ignores a stale clarification when all required booking details were extracted", async () => {
  const value = { ...parsed, clarification: "Iltimos, xonani qidirish uchun sana, vaqt va odamlar sonini belgilang." };
  assert.equal((await interpretRequest("Ertaga soat 14:00 da 90 daqiqaga 30 kishi", options, "complete-with-clarification", { key: "test", fetch: mock(value) })).clarification, "");
});
test("assistant rejects unrecognized equipment and malformed time", async () => {
  await assert.rejects(interpretRequest("room", options, "invalid1", { key: "test", fetch: mock({ ...parsed, equipment: ["999"] }) }), { code: "AI_UNAVAILABLE" });
  await assert.rejects(interpretRequest("room", options, "invalid2", { key: "test", fetch: mock({ ...parsed, to: "13:00" }) }), { code: "AI_UNAVAILABLE" });
});
test("assistant reports missing key and provider failure", async () => {
  await assert.rejects(interpretRequest("room", options, "missing", { key: "" }), { code: "NOT_CONFIGURED" });
  await assert.rejects(interpretRequest("room", options, "down", { key: "test", fetch: async () => ({ ok: false }) }), { code: "AI_UNAVAILABLE" });
});
