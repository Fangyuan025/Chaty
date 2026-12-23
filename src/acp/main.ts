import { heard, host } from "./env";
import { METHOD_NOT_FOUND, Peer, RpcError } from "./rpc";
import { Session } from "./session";
import { setup } from "./setup";

type Json = Record<string, unknown>;

let session: Session | null = null;
const peer = new Peer(
  (line) => host.say(line),
  async (method, params, after) => {
    if (!session) throw new RpcError(METHOD_NOT_FOUND, "the session has not been started");
    switch (method) {
      case "session/new":
      case "session/load":
      case "session/resume":
        return session.open(method, params, after);
      case "session/prompt":
        return session.prompt((params.prompt as Json[]) ?? [], after);
      case "session/cancel":
        return session.cancel();
      case "session/set_mode":
        return session.setMode(params.modeId);
      case "session/set_config_option":
        return session.set(String(params.configId), params.value);
      default:
        throw new RpcError(METHOD_NOT_FOUND, `Method not found: ${method}`);
    }
  },
);

if (host.mode === "setup") setup();
else heard.line = (msg) => {
  const m = msg as Json;
  // The front's first word: which session this process is.
  if (m.chaty === "start") session = new Session(String(m.sessionId), (m.clientCapabilities as Json) ?? {}, peer, String(m.client ?? ""));
  else void peer.hear(m);
};
heard.closed = () => {
  if (host.mode === "setup") return host.exit();
  void (session?.close() ?? Promise.resolve()).finally(() => host.exit());
};
