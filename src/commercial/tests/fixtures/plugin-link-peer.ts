/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import {
  PROTOCOL_VERSION,
  mintDocumentId,
  type DocumentReport,
  type AuthorizingUser,
} from "@framelink/plugin/protocol";
import { LinkCredentialStore, linkProof } from "~/commercial/plugin-bridge/link-credential.js";
import { openInstanceOf } from "./fake-plugin-socket.js";
import { TEST_DOCUMENT_REPORT, TEST_AUTHORIZING_USER } from "./write-access.js";

/**
 * Answer the link-setup envelope the way a plugin paired with the current state dir would (or, with
 * `paired: false`, one never paired), for tests that drive a real socket. The introduction reports
 * `document`, TEST_DOCUMENT unless told otherwise. Returns whether `frame` was a setup frame it answered.
 */
export function answerLinkSetup(
  send: (frame: Record<string, unknown>) => void,
  frame: Record<string, unknown>,
  {
    credentials = new LinkCredentialStore(),
    owner = TEST_AUTHORIZING_USER,
    paired = true,
    document = TEST_DOCUMENT_REPORT,
  }: {
    credentials?: LinkCredentialStore;
    owner?: AuthorizingUser | null;
    paired?: boolean;
    document?: DocumentReport;
  } = {},
): boolean {
  if (frame.type === "HELLO") {
    send({ type: "HELLO_RESULT", id: frame.id, protocolVersion: PROTOCOL_VERSION });
    return true;
  }
  if (frame.type === "AUTHENTICATE" && !paired) {
    send({ type: "LINK_UNPAIRED", id: frame.id });
    return true;
  }
  if (frame.type === "AUTHENTICATE") {
    const credential = credentials.readOrCreate();
    send({
      type: "LINK_PROOF",
      id: frame.id,
      proof: linkProof(credential, String(frame.nonce)),
      owner,
    });
    return true;
  }
  // The instance is the document id: one peer per document, so OPEN_INSTANCES names the same one.
  const instance = document.kind === "identified" ? document.documentId : mintDocumentId();
  if (frame.type === "INTRODUCE") {
    send({ type: "INTRODUCED", id: frame.id, document, instance });
    return true;
  }
  if (frame.type === "OPEN_INSTANCES") {
    const self = document.kind === "identified" ? [openInstanceOf(document, instance)] : [];
    send({ type: "OPEN_INSTANCES_RESULT", id: frame.id, openInstances: self });
    return true;
  }
  return false;
}
