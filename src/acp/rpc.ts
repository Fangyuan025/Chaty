/** JSON-RPC over the line to the editor (through the front, router.rs). */

export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}
export const AUTH_REQUIRED = -32000;
export const INTERNAL = -32603;
export const INVALID_PARAMS = -32602;
export const METHOD_NOT_FOUND = -32601;
export const NOT_FOUND = -32002;

type Json = Record<string, unknown>;

export class Peer {
  private waiting = new Map<number, { resolve(v: Json): void; reject(e: unknown): void }>();
  private next = 1;

  constructor(
    private say: (line: string) => void,
    /** Answers a request, or hears a notification. What it hands to `after`
     *  is done once the answer has been sent. */
    private handle: (method: string, params: Json, after: (fn: () => void) => void) => Promise<unknown>,
  ) {}

  private send(msg: Json): void {
    this.say(JSON.stringify({ jsonrpc: "2.0", ...msg }));
  }

  notify(method: string, params: Json): void {
    this.send({ method, params });
  }

  request(method: string, params: Json): Promise<Json> {
    return new Promise((resolve, reject) => {
      const id = this.next++;
      this.waiting.set(id, { resolve, reject });
      this.send({ id, method, params });
    });
  }

  async hear(msg: Json): Promise<void> {
    const id = msg.id as number | string | undefined;
    if (typeof msg.method !== "string") {
      const w = this.waiting.get(id as number);
      this.waiting.delete(id as number);
      if (msg.error) w?.reject(new RpcError(Number((msg.error as Json).code), String((msg.error as Json).message)));
      else w?.resolve((msg.result ?? {}) as Json);
      return;
    }
    const later: (() => void)[] = [];
    try {
      const result = await this.handle(msg.method, (msg.params ?? {}) as Json, (fn) => later.push(fn));
      if (id !== undefined) this.send({ id, result: result ?? {} });
    } catch (e) {
      const code = e instanceof RpcError ? e.code : INTERNAL;
      if (id !== undefined) this.send({ id, error: { code, message: e instanceof Error ? e.message : String(e) } });
      else console.error(e);
    }
    for (const fn of later) fn();
  }
}
