import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Checkbox from "@mui/material/Checkbox";
import Chip from "@mui/material/Chip";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import FolderOutlinedIcon from "@mui/icons-material/FolderOutlined";
import type { PublishForm, PublishInput, PublishModelFile } from "../../api/publish";

type Props = {
  form: PublishForm;
  input: PublishInput;
  onChange: (changes: Partial<PublishInput>) => void;
};

const keyOf = (f: { id: string; kind: string }) => `${f.kind}:${f.id}`;
/** The colour of a file's chip: what it is to its model. */
const ROLE_COLOR: Record<string, "primary" | "default" | "secondary"> = {
  MODEL: "primary",
  PREPARED: "secondary",
};

/** Which of the model's files go, in their folders as the site keeps them: its model files, its supporting files and
 *  the prepared print, ticked as they start; the site reads what each one is. */
export default function FilesStep({ form, input, onChange }: Props) {
  const { t } = useTranslation("models");
  const picked = new Set(input.files.map(keyOf));
  const folders = new Map<string, PublishModelFile[]>();
  for (const file of form.files) {
    const folder = file.folder ?? "";
    folders.set(folder, [...(folders.get(folder) ?? []), file]);
  }
  const toggle = (file: PublishModelFile) =>
    onChange({
      files: picked.has(keyOf(file))
        ? input.files.filter((f) => keyOf(f) !== keyOf(file))
        : form.files.filter((f) => f === file || picked.has(keyOf(f))).map((f) => ({ id: f.id, kind: f.kind })),
    });

  return (
    <Stack spacing={1.5}>
      <Typography variant="body2" color="text.secondary">
        {t("publish.files.count", { count: input.files.length, total: form.files.length })}
      </Typography>
      {[...folders.entries()]
        .toSorted(([a], [b]) => a.localeCompare(b))
        .map(([folder, files]) => (
          <Box key={folder || "/"}>
            {folder && (
              <Stack direction="row" spacing={0.75} alignItems="center" sx={{ mb: 0.5, color: "text.secondary" }}>
                <FolderOutlinedIcon fontSize="small" aria-hidden />
                <Typography variant="caption" fontWeight={600}>
                  {folder}
                </Typography>
              </Stack>
            )}
            {files.map((file) => (
              <Stack key={keyOf(file)} direction="row" spacing={1} alignItems="center" sx={{ pl: folder ? 2 : 0 }}>
                <Checkbox
                  size="small"
                  checked={picked.has(keyOf(file))}
                  onChange={() => toggle(file)}
                  slotProps={{ input: { "aria-label": t("publish.files.include", { name: file.filename }) } }}
                />
                <Typography variant="body2" noWrap sx={{ flex: 1, minWidth: 0 }} title={file.filename}>
                  {file.filename}
                </Typography>
                <Chip
                  size="small"
                  variant="outlined"
                  color={ROLE_COLOR[file.role] ?? "default"}
                  label={t(`publish.files.role.${file.role}`)}
                />
              </Stack>
            ))}
          </Box>
        ))}
    </Stack>
  );
}
