/**
 * Single entry point for encoding/decoding realtime frames; nothing else imports the generated code directly.
 * Frames are binary protobuf; permessage-deflate is negotiated automatically by the runtime and the browser.
 */
import { create, fromBinary, toBinary, type MessageInitShape } from "@bufbuild/protobuf";
import { ClientFrameSchema, ServerFrameSchema, type ClientFrame, type ServerFrame } from "./gen/realtime/v1/realtime_pb.ts";

export * from "./gen/realtime/v1/realtime_pb.ts";

/** WebSocket subprotocol; the server rejects anything else so the protocol can be versioned */
export const REALTIME_SUBPROTOCOL = "sp.rt.v1";

export function encodeClient(init: MessageInitShape<typeof ClientFrameSchema>): Uint8Array {
  return toBinary(ClientFrameSchema, create(ClientFrameSchema, init));
}
export function decodeClient(bytes: Uint8Array): ClientFrame {
  return fromBinary(ClientFrameSchema, bytes);
}
export function encodeServer(init: MessageInitShape<typeof ServerFrameSchema>): Uint8Array {
  return toBinary(ServerFrameSchema, create(ServerFrameSchema, init));
}
export function decodeServer(bytes: Uint8Array): ServerFrame {
  return fromBinary(ServerFrameSchema, bytes);
}
