import JSZip from "jszip";

/** A print profile's project (one coin, object 2) with a logo inside the coin as an object of its own, in a second
 *  colour, as some designs come: placed where the coin is, `lift` mm above it. Slicers print each object from the bed
 *  up, so the two clash; lifted past the printer's height, they can't be merged either. */
export async function withInlay(bytes: Buffer, { lift = 0 }: { lift?: number } = {}): Promise<Buffer> {
  const zip = await JSZip.loadAsync(bytes);
  const root = await zip.file("3D/3dmodel.model")!.async("string");
  const coin = root.match(/<item objectid="2" transform="1 0 0 0 1 0 0 0 1 ([-\d.]+) ([-\d.]+) [-\d.]+"/);
  if (!coin) throw new Error("withInlay takes a project whose coin is object 2, placed by a plain transform");
  const place = `transform="1 0 0 0 1 0 0 0 1 ${coin[1]} ${coin[2]} ${lift}" printable="1"`;
  zip.file(
    "3D/3dmodel.model",
    root
      .replace(
        "</resources>",
        `<object id="4" type="model"><components><component p:path="/3D/Objects/object_3.model" objectid="3"/></components></object></resources>`,
      )
      .replace("</build>", `<item objectid="4" ${place}/></build>`),
  );
  zip.file(
    "3D/Objects/object_3.model",
    `<?xml version="1.0"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
 <resources>
  <object id="3" type="model"><mesh>
   <vertices><vertex x="1" y="1" z="0"/><vertex x="4" y="1" z="0"/><vertex x="1" y="4" z="0"/><vertex x="1" y="1" z="3"/></vertices>
   <triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="0" v2="3" v3="2"/><triangle v1="1" v2="2" v3="3"/></triangles>
  </mesh></object>
 </resources>
 <build/>
</model>`,
  );
  const settingsFile = zip.file("Metadata/model_settings.config");
  if (settingsFile) {
    const config = await settingsFile.async("string");
    zip.file(
      "Metadata/model_settings.config",
      config
        .replace(
          "<plate>",
          `<object id="4"><metadata key="name" value="Logo"/><metadata key="extruder" value="2"/></object>\n  <plate>`,
        )
        .replace(
          "</plate>",
          `<model_instance><metadata key="object_id" value="4"/><metadata key="instance_id" value="0"/></model_instance></plate>`,
        ),
    );
  }
  const project = JSON.parse(await zip.file("Metadata/project_settings.config")!.async("string")) as {
    filament_colour?: string[];
  };
  if ((project.filament_colour ?? []).length < 2) {
    project.filament_colour = [...(project.filament_colour ?? ["#FF0000"]), "#00FF00"];
    zip.file("Metadata/project_settings.config", JSON.stringify(project));
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
