import React from "react";
import { useTranslation } from "react-i18next";
import { keyframes } from "@emotion/react";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Dialog from "@mui/material/Dialog";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import IconButton from "@mui/material/IconButton";
import InputAdornment from "@mui/material/InputAdornment";
import ListItemButton from "@mui/material/ListItemButton";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import CheckIcon from "@mui/icons-material/Check";
import CloseIcon from "@mui/icons-material/Close";
import GroupOutlinedIcon from "@mui/icons-material/GroupOutlined";
import SearchIcon from "@mui/icons-material/Search";
import TravelExploreIcon from "@mui/icons-material/TravelExplore";
import { chatsApi, type PartnerRoom } from "../../api/chats";
import { UnauthorizedError } from "../../api/client";
import Segmented from "../controls/Segmented";
import HelpTip from "../HelpTip";
import InstanceAvatar from "../InstanceAvatar";
import { ListRowSkeletons } from "../ListSkeleton";
import { useToast } from "../ToastProvider";
import { RoomMark } from "./ChatAvatar";
import { useChats } from "./ChatsContext";

const appear = keyframes`
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: none; }
`;

const ALL = "all";

/** Public rooms on partner instances, by instance, to join: joining opens the room (`onOpen`), which its host keeps. */
export default function PartnerRoomsDialog({
  onClose,
  onOpen,
  onUnauthorized,
}: {
  onClose: () => void;
  onOpen: (chatId: string) => void;
  onUnauthorized?: () => void;
}) {
  const { t } = useTranslation(["app", "common"]);
  const showToast = useToast();
  const { putChat } = useChats();
  const [rooms, setRooms] = React.useState<PartnerRoom[] | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [instance, setInstance] = React.useState(ALL);
  const [joining, setJoining] = React.useState<string | null>(null);

  // Only the latest read counts: one started before another, or before the dialog closed, is dropped.
  const reads = React.useRef(0);
  // Only the latest Open or Join opens a room: one the user went past, by starting another, doesn't.
  const actions = React.useRef(0);
  // Rooms joined while it's open, with the newest read by then: a read started before a join finished may not have it
  // yet, so that room still shows joined; one started after says as the server does (a refusal since, say).
  const joined = React.useRef(new Map<string, { chatId: string; read: number }>());
  const withJoined = React.useCallback(
    (found: PartnerRoom[], read: number) =>
      found.map((item) => {
        const mine = joined.current.get(item.id);
        return !item.chat_id && mine && read <= mine.read ? { ...item, chat_id: mine.chatId } : item;
      }),
    [],
  );
  const load = React.useCallback(() => {
    const read = ++reads.current;
    setFailed(false);
    chatsApi.partnerRooms().then(
      (found) => {
        if (read === reads.current) setRooms(withJoined(found, read));
      },
      (err) => {
        if (read !== reads.current) return;
        if (err instanceof UnauthorizedError) onUnauthorized?.();
        else setFailed(true);
      },
    );
  }, [onUnauthorized, withJoined]);
  React.useEffect(() => {
    load();
    return () => {
      reads.current += 1;
    };
  }, [load]);
  // Closed while a join was under way: the room is still added to the list, but not opened over where the user went since.
  const stillOpen = React.useRef(true);
  React.useEffect(() => {
    stillOpen.current = true;
    return () => {
      stillOpen.current = false;
    };
  }, []);

  // A join refused since the list was read leaves no room to open: the list is read again first, and that room then
  // shows Join. Can't be read: opened as before.
  const openJoined = async (room: PartnerRoom) => {
    const action = ++actions.current;
    const read = ++reads.current;
    let fresh: PartnerRoom[] | null = null;
    try {
      fresh = await chatsApi.partnerRooms();
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        onUnauthorized?.();
        return;
      }
    }
    if (read !== reads.current || action !== actions.current || !stillOpen.current) return;
    if (!fresh) {
      if (room.chat_id) onOpen(room.chat_id);
      return;
    }
    const listed = withJoined(fresh, read);
    setRooms(listed);
    const chatId = listed.find((item) => item.id === room.id)?.chat_id;
    if (chatId) onOpen(chatId);
  };

  const join = async (room: PartnerRoom) => {
    if (joining) return;
    const action = ++actions.current;
    setJoining(room.id);
    try {
      const chat = await chatsApi.joinPartnerRoom(room.id);
      putChat(chat);
      // Joined all the same when a later Open went past it (or the dialog closed): its row says so, also over a list read
      // started before (an Open's, which still opens its room), and Join is free again.
      joined.current.set(room.id, { chatId: chat.id, read: reads.current });
      if (stillOpen.current && action === actions.current) onOpen(chat.id);
      else {
        setRooms(
          (current) => current?.map((item) => (item.id === room.id ? { ...item, chat_id: chat.id } : item)) ?? current,
        );
        setJoining(null);
      }
    } catch (err) {
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else showToast({ message: err instanceof Error ? err.message : t("chats.actionFailed"), severity: "error" });
      setJoining(null);
    }
  };

  const instances = [...new Map((rooms ?? []).map((room) => [room.instance.origin, room.instance])).values()];
  // The instance picked, while it still lists rooms: one gone from a list read again shows them all.
  const picked = instances.some((item) => item.origin === instance) ? instance : ALL;
  const term = query.trim().toLocaleLowerCase();
  const shown = (rooms ?? []).filter(
    (room) =>
      (picked === ALL || room.instance.origin === picked) &&
      (!term || `${room.name} ${room.description ?? ""}`.toLocaleLowerCase().includes(term)),
  );
  const groups = instances
    .map((item) => ({ instance: item, rooms: shown.filter((room) => room.instance.origin === item.origin) }))
    .filter((group) => group.rooms.length > 0);

  let body: React.ReactNode;
  if (failed) {
    body = (
      <Alert
        severity="error"
        action={
          <Button color="inherit" size="small" onClick={load}>
            {t("common:retry")}
          </Button>
        }
      >
        {t("chats.partnerRoomsFailed")}
      </Alert>
    );
  } else if (rooms === null) {
    body = (
      <Box sx={{ pt: 1 }}>
        <ListRowSkeletons count={4} leadSize={36} twoLines />
      </Box>
    );
  } else if (!rooms.length) {
    body = (
      <Stack alignItems="center" spacing={1} sx={{ py: 4, textAlign: "center" }}>
        <TravelExploreIcon sx={{ fontSize: 36, color: "text.disabled" }} />
        <Typography variant="body2" color="text.secondary">
          {t("chats.noPartnerRooms")}
        </Typography>
      </Stack>
    );
  } else if (!groups.length) {
    body = (
      <Typography variant="body2" color="text.secondary" sx={{ py: 3, textAlign: "center" }}>
        {t("chats.noRoomsFound")}
      </Typography>
    );
  } else {
    body = groups.map((group) => (
      <Box key={group.instance.origin} component="section" aria-label={group.instance.name}>
        <Stack direction="row" alignItems="center" spacing={0.75} sx={{ px: 1, pt: 1.5, pb: 0.5 }}>
          <InstanceAvatar origin={group.instance.origin} name={group.instance.name} size={16} />
          <Typography variant="overline" color="text.secondary" noWrap sx={{ lineHeight: 1.5, fontWeight: 700 }}>
            {group.instance.name}
          </Typography>
        </Stack>
        {group.rooms.map((room) => (
          <PartnerRoomRow
            key={room.id}
            room={room}
            joining={joining === room.id}
            disabled={joining !== null}
            onJoin={() => void join(room)}
            onOpen={() => void openJoined(room)}
          />
        ))}
      </Box>
    ));
  }

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm" aria-labelledby="partner-rooms-title">
      <DialogTitle
        id="partner-rooms-title"
        sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1, pr: 1.5 }}
      >
        <Stack direction="row" alignItems="center" spacing={0.5} sx={{ minWidth: 0 }}>
          <span>{t("chats.partnerRooms")}</span>
          <HelpTip text={t("chats.partnerRoomsHelp")} />
        </Stack>
        <Tooltip title={t("common:close")}>
          <IconButton size="small" onClick={onClose} aria-label={t("common:close")}>
            <CloseIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </DialogTitle>
      <DialogContent sx={{ pt: 0 }}>
        {rooms && rooms.length > 0 && (
          <Stack spacing={1.25} sx={{ pt: 0.5, pb: 0.5 }}>
            <TextField
              size="small"
              fullWidth
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("chats.searchRooms")}
              inputProps={{ "aria-label": t("chats.searchRooms") }}
              InputProps={{
                startAdornment: (
                  <InputAdornment position="start">
                    <SearchIcon fontSize="small" />
                  </InputAdornment>
                ),
              }}
            />
            {instances.length > 1 && (
              <Segmented
                label={t("chats.filterByInstance")}
                value={picked}
                onChange={setInstance}
                options={[
                  { value: ALL, label: t("chats.allInstances") },
                  ...instances.map((item) => ({
                    value: item.origin,
                    label: item.name,
                    startIcon: <InstanceAvatar origin={item.origin} name={item.name} size={14} />,
                  })),
                ]}
              />
            )}
          </Stack>
        )}
        <Box sx={{ minHeight: 160, pb: 1 }}>{body}</Box>
      </DialogContent>
    </Dialog>
  );
}

export function PartnerRoomRow({
  room,
  joining,
  disabled,
  onJoin,
  onOpen,
}: {
  room: PartnerRoom;
  joining: boolean;
  disabled: boolean;
  onJoin: () => void;
  onOpen: () => void;
}) {
  const { t } = useTranslation("app");
  const joined = Boolean(room.chat_id);
  // Its host by name and address: two instances of one name, each with a room of one name, are told apart.
  const instanceLabel = `${room.instance.name} (${room.instance.origin})`;
  const content = (
    <>
      <RoomMark seed={room.id} isPublic host={room.instance} size={36} />
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography variant="body2" noWrap fontWeight={500}>
          {room.name}
        </Typography>
        {room.description && (
          <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block" }}>
            {room.description}
          </Typography>
        )}
      </Box>
      <Tooltip title={t("chats.memberCount", { count: room.member_count })}>
        <Stack
          direction="row"
          alignItems="center"
          spacing={0.5}
          aria-label={t("chats.memberCount", { count: room.member_count })}
          sx={{ color: "text.secondary", flexShrink: 0 }}
        >
          <GroupOutlinedIcon sx={{ fontSize: 16 }} />
          <Typography variant="caption">{room.member_count}</Typography>
        </Stack>
      </Tooltip>
    </>
  );
  const rowSx = {
    display: "flex",
    alignItems: "center",
    gap: 1.25,
    px: 1,
    py: 0.75,
    borderRadius: 1,
    animation: `${appear} 180ms ease-out`,
    "@media (prefers-reduced-motion: reduce)": { animation: "none" },
  };
  if (joined) {
    return (
      <ListItemButton
        onClick={onOpen}
        aria-label={t("chats.openRoom", { name: room.name, instance: instanceLabel })}
        sx={rowSx}
      >
        {content}
        <Stack
          direction="row"
          alignItems="center"
          spacing={0.5}
          sx={{ color: "text.secondary", flexShrink: 0, minWidth: 72, justifyContent: "flex-end" }}
        >
          <CheckIcon sx={{ fontSize: 16 }} />
          <Typography variant="caption">{t("chats.joined")}</Typography>
        </Stack>
      </ListItemButton>
    );
  }
  return (
    <Box sx={rowSx}>
      {content}
      <Button
        size="small"
        variant="outlined"
        onClick={onJoin}
        disabled={disabled}
        aria-label={t("chats.joinRoom", { name: room.name, instance: instanceLabel })}
        startIcon={joining ? <CircularProgress size={12} color="inherit" /> : undefined}
        sx={{ flexShrink: 0, minWidth: 72 }}
      >
        {t("chats.join")}
      </Button>
    </Box>
  );
}
