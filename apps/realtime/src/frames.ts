import { encodeServer, type ServerFrame } from "@app/contracts/realtime";
import type { MessageInitShape } from "@bufbuild/protobuf";
import type { ServerFrameSchema } from "@app/contracts/realtime";

export type ServerInit = MessageInitShape<typeof ServerFrameSchema>;
export type ServerBody = NonNullable<ServerInit["body"]>;

/** Encode a server frame. ack = 0 marks a server-initiated push. */
export function frame(body: ServerBody, ack = 0): Uint8Array {
  return encodeServer({ ack, body } as ServerInit);
}

export type { ServerFrame };
