-- set_model_file_role makes a sliced file a model's prepared print, which add_model_files did on its own before. A
-- token that may add files gets it too, so an assistant that relied on that keeps working; its user can untick it.
UPDATE "User"
SET "apiTokenMcpTools" = array_append("apiTokenMcpTools", 'set_model_file_role')
WHERE 'add_model_files' = ANY("apiTokenMcpTools")
  AND NOT ('set_model_file_role' = ANY("apiTokenMcpTools"));
