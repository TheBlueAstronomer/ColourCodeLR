import { describe, expect, it } from "vitest";
import { handleEngineWorkerRequest } from "../../src/engine/worker";
import type { EngineWorkerResponse } from "../../src/types/contract";

describe("engine worker request dispatch", () => {
  it("emits an error response for unknown request types so callers never hang", () => {
    const messages: EngineWorkerResponse[] = [];
    handleEngineWorkerRequest({ type: "bogus", requestId: 42 }, (msg) =>
      messages.push(msg)
    );
    expect(messages).toHaveLength(1);
    expect(messages[0].type).toBe("error");
    if (messages[0].type === "error") {
      expect(messages[0].requestId).toBe(42);
      expect(messages[0].message).toContain("bogus");
    }
  });

  it("emits requestId -1 for null or malformed payloads", () => {
    const messages: EngineWorkerResponse[] = [];
    handleEngineWorkerRequest(null, (msg) => messages.push(msg));
    handleEngineWorkerRequest({ type: "nope" }, (msg) => messages.push(msg));
    expect(messages).toHaveLength(2);
    for (const msg of messages) {
      expect(msg.type).toBe("error");
      expect(msg.requestId).toBe(-1);
    }
  });
});
