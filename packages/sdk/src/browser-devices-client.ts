import type {
  CreateBrowserPairingRequest,
  CreateBrowserPairingResponse,
  ListBrowserDevicesResponse,
} from "@sourceweft/contracts/browser";
import { HttpClient } from "./http-client";

/**
 * The user's connected browsers. Claiming a pairing is the extension's step and
 * is not here.
 */
export class BrowserDevicesClient {
  constructor(private readonly http: HttpClient) {}

  /** Only a page of the web app may call this: the server checks Origin. */
  createPairing(input: CreateBrowserPairingRequest) {
    return this.http.post<CreateBrowserPairingResponse>(
      "/v1/browser-devices/pairings",
      input,
    );
  }

  list() {
    return this.http.get<ListBrowserDevicesResponse>("/v1/browser-devices");
  }

  revoke(deviceId: string) {
    return this.http.delete<{ revoked: true }>(
      `/v1/browser-devices/${encodeURIComponent(deviceId)}`,
    );
  }
}
