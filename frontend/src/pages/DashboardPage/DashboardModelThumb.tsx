import ListItemAvatar from "@mui/material/ListItemAvatar";
import type { DashboardModel } from "../../api/dashboard";
import ModelThumb from "../../components/media/ModelThumb";

/** A dashboard list row's picture. */
export default function DashboardModelThumb({ model }: { model: DashboardModel }) {
  return (
    <ListItemAvatar sx={{ minWidth: 48 }}>
      <ModelThumb model={model} size={40} />
    </ListItemAvatar>
  );
}
