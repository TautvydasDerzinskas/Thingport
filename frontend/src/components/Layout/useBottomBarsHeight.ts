import { useAiDescriptionRun, useAiRun } from "./AiRunContext";
import { useModelRepair } from "./ModelRepairContext";
import { useStorageMove } from "./StorageMoveContext";

/** One progress bar's height in the stack along the bottom of the window. */
const BAR_HEIGHT = 64;

/** How far up the progress bars along the bottom of the window reach, in px (AiRunProgressBar, StorageMoveProgressBar,
 *  ModelRepairProgressBar): what's pinned to the bottom sits above them. Only inside AppLayout. */
export function useBottomBarsHeight(): number {
  const { running: aiRunning } = useAiRun();
  const { running: descriptionsRunning } = useAiDescriptionRun();
  const { running: filesMoving } = useStorageMove();
  const { running: repairing } = useModelRepair();
  return BAR_HEIGHT * [aiRunning, descriptionsRunning, filesMoving, repairing].filter(Boolean).length;
}
