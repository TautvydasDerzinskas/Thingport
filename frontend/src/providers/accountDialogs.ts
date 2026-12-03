// A provider whose users each connect an account of their own in a dialog of its own, beside what its tile connects
// (Thingiverse's own-app sign-in, beside the instance's App Token): the slot it fills and the dialog.

import type { ComponentType } from "react";
import type { SlotName } from "../api/providers";
import type { ProviderId } from "./index.generated";
import ThingiverseAccountDialog from "./thingiverse/AccountDialog";

export type AccountDialogProps = { open: boolean; onClose: () => void; onUnauthorized?: () => void };

export const ACCOUNT_DIALOGS: Partial<
  Record<ProviderId, { slot: SlotName; Dialog: ComponentType<AccountDialogProps> }>
> = {
  thingiverse: { slot: "publish", Dialog: ThingiverseAccountDialog },
};
