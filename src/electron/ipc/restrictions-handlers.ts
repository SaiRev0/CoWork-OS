import { ipcMain } from "electron";
import { getRestrictions } from "../extensions/restriction-service";

/** Read-only: lets the renderer hide UI for restricted features. Backend gates enforce independently. */
export const RESTRICTIONS_GET_CHANNEL = "restrictions:get";

export function setupRestrictionsHandlers(): void {
  ipcMain.handle(RESTRICTIONS_GET_CHANNEL, () => getRestrictions());
}
