/** What a drag does over a drop zone: files are taken, or held back while it's disabled so the browser doesn't open
 *  them in the page's place; anything else passes on. */
export function dragAction(types: readonly string[], disabled: boolean | undefined): "take" | "hold" | "pass" {
  if (!types.includes("Files")) return "pass";
  return disabled ? "hold" : "take";
}
