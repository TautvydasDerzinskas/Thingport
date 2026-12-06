import { LIMITS } from "../studio/document.generated";

// What the studio_guide MCP tool hands an assistant before it designs anything in Studio: how a design is put
// together, how faces and edges are named, what each step can and can't do, and a few recipes. The tools' own
// descriptions have the details of their arguments.

export const STUDIO_GUIDE = `# Studio: designing printable parts

Studio is Thingport's CAD page. A design is a list of features built in order; every studio_ tool is a step the user
can take on the page too, and the page shows each step as you take it. The user may change the design while you work:
read it again (studio_get_design) before building on something.

## The world

- Millimetres. Z is up; the bed is the XY plane at z = 0. The front is -Y, the right side +X.
- Every tool takes and gives sizes in mm. The person sees and types them in the design's display_units (mm, cm or
  in, from studio_get_design), as a CAD document's units: talk to them in those (1 in is 25.4 mm), and work in mm.
- A box, cylinder, cone or torus has its origin at the centre of its base, a sphere at its lowest point: position
  z = 0 stands it on the bed.
- Rotation is in degrees about the world X, then Y, then Z axis.

## How a design is built

- Features have ids like box-1, sketch-4, fillet-7. Ids are never reused.
- A body made from others owns them: a boolean owns its bodies, an extrude its sketch, a fillet, hole, shell or
  press/pull the body it changed, a split's two parts their source. Owned features drop out of top_level and stay
  editable: change one and everything built on it follows. Deleting the newer feature gives back what it owned.
- Work on top-level bodies. A tool refuses a body that's already part of another, and says which.
- studio_get_design lists every feature, each body's size and volume, and problems (a feature that couldn't be made
  and why). Check problems after each step.

## Profiles, build plates and colors

- studio_get_design lists profiles and their plates in order. A design starts with profile-1 and plate-1. New
  bodies go on plate-1 unless you pass plate_id. studio_create_profile adds an empty profile. Pass its profile_id
  to studio_create_plate to add a plate there.
- studio_move_profile reorders profiles. studio_move_plate takes a one-based position within its profile and
  an optional destination profile_id. studio_set_profile_visibility excludes a profile and all its plates from saving,
  downloads and print checks. studio_set_plate_visibility controls one plate. Only hide items when the user asks.
- Use studio_move_to_plate for existing bodies or sketches. Their local positions stay the same. Two different
  plates can have bodies at the same coordinates. Use studio_set_body_color with an RGB hex color on each body.
- studio_import_model accepts defer_plates: true for a 3MF in a new design. The result lists pending_plate_ids,
  and studio_get_design marks those plates with pending_import. Use studio_load_source_plate with the plate_id
  to bring in its bodies before editing or viewing that plate. Load all shown pending plates before studio_check_print.
- Use studio_import_model with all_files: true to open a library model's 3D plates as separate profiles in a new
  design. Sliced and laser plates and supporting files are left out. Its 3MF build plates load on demand.
- studio_view_design can show an individual plate by plate_id. Saving to the library preserves plates and colors in 3MF;
  studio_save_to_library's picture_plate_id picks the plate the new model is pictured by.

## Naming faces and edges

Faces and edges aren't stored as such: a body is a mesh. Name them by where they are, in the world:

- Call studio_inspect_body for the body. It lists its flat faces (a point on each and its outward normal, largest
  first) and its straight sharp edges (both ends, whether it's an outside (convex) or inside edge, and the angle).
- Pass a face as { point, normal } and an edge as { a, b }, copied from that list.
- The reference is kept in the body's own frame, so it follows the body if it moves later. If an edit removes the face
  or edge, the feature reports a problem rather than guessing.

## Making shapes

- add_box, add_cylinder, add_cone, add_sphere, add_torus. Cylinders and cones can round or bevel their rims
  (top_edge, bottom_edge).
- add_sketch on XY, XZ or YZ, or on a flat face (face: { point, normal }; the reply says where u and v point; on a wall
  v is up). Draw rectangles, circles, polygons and text in the sketch's [u, v] millimetres; rectangles and polygons
  take corner_radius; shapes marked hole are cut out of the others.
- add_text writes words as a solid in one step: raised letters on a plane, or embossed (join) or engraved (cut) on a
  body's flat face. size is a capital letter's height; 6 mm or more prints well. The reply says when a font has no
  letter for a character, and which fonts do.
- trace_picture turns one of the design's pictures (one attached to a prompt) into a sketch outline: the exact way to
  make a logo, a silhouette or a drawn outline, holes kept. Give height to extrude it at once; for an object in a
  photo, build it from shapes instead and compare it with studio_view_design.
- extrude a sketch: a distance (negative goes the other way), symmetric, start_offset, a taper in degrees (a draft),
  and top_edge / bottom_edge rounding or bevel. operation join, cut or intersect with target_id works it into another
  body in the same step.
- revolve a sketch about its u or v axis, by an angle up to 360°. Its shapes must all be on one side of the axis.

## Changing a body

- press_pull: move a flat face straight out (adds) or in (cuts), keeping its outline.
- fillet / chamfer: round or bevel straight edges between flat faces, many at once. Outside edges are cut, inside
  edges filled. Two at a corner meet in a mitre; three at a square corner get a ball corner. Refused, with the reason,
  when the size is too big for the faces, or at a corner it can't blend (three edges at a corner that isn't square, an
  outside and an inside edge at one corner). Curved edges can't be filleted: use a cylinder's or an extrude's own
  edge options.
- hole: at a point on the surface with its outward normal; a depth or right through; counterbore or countersink.
- shell: hollow a body with walls of a thickness (flat walls exact; round inside edges and corners never thinner, at
  most 2.5% thicker), optionally leaving flat faces open for the hollow to run out through. Bodies over
  ${LIMITS.shellTriangles} triangles are refused: shell parts before combining them.
- split: by a plane (two parts, front and back of its normal) or by another body (inside and outside; the cutting body
  stays). Good for cutting a model into printable pieces.
- separate_parts: makes each loose part of a body (each piece not touching the rest) a body of its own, largest first,
  each with its own origin at its base's middle. A hollow inside a part stays with it. Parts that overlap without being
  joined come apart too; a boolean on a body that still holds such parts counts their overlap twice, so separate them
  and union them first.
- boolean: union, subtract or intersect bodies; keep_tools leaves the tools as they are.
- linear_pattern / circular_pattern / mirror copy a body in a row or grid, round an axis, or across a plane, as one
  editable body: a row of pegs, bolt holes round a flange (pattern one hole's cylinder, then subtract the pattern), a
  symmetric part built one half at a time. Prefer them to duplicating and placing copies by hand.
- hull: the convex body around several (a rounded slot from two cylinders, a smooth handle from spheres).
- align lines a body up with another's box or the bed (start, center, end, before, after per axis, with a gap): put
  things on top of, beside or centred on each other without working out coordinates. lay_flat turns a body so a face
  lies on the bed, for printing.
- set_transform (absolute) and scale_feature (a factor) move, turn and size a body.
- update_feature changes any feature's numbers later, e.g. a fillet's radius or a hole's diameter.
- studio_save_to_library saves the design to the user's library as a new model (a 3MF with its plates and colors, a picture and their requests
  as its description). Save only when the user asks.
- import_model brings in a library model's STL, 3MF, STEP, OBJ or GLB (find it with search_models). A closed mesh works
  with everything above; one with gaps can only be moved, scaled and exported. A 3MF imports each printable object
  with its plate, placement, and any uniform body color. A body that contains several loose meshes can be split
  with separate_parts.

## Recipes

A rounded block with a counterbored hole:
1. add_box width 40, depth 30, height 12.
2. studio_inspect_body box-1; fillet all 12 edges with radius 2 (or only the 4 vertical ones).
3. hole on fillet-2 at point [0, 0, 12], normal [0, 0, 1], diameter 5.5, counterbore { diameter 10, depth 5 }.

A tray with a lid lip:
1. add_box 80 × 60 × 30; shell with thickness 2 and open_faces the top face ([0, 0, 30], [0, 0, 1]).
2. add_sketch on XY offset 28 with a rectangle 78 × 58, extrude 2 with operation cut and target_id the shell, for a
   recess the lid sits in.

A flange with six bolt holes:
1. add_cylinder radius 30, height 5; add_cylinder radius 2, height 20, position [22, 0, -5].
2. circular_pattern cylinder-2 with count 6; boolean subtract the pattern from cylinder-1.

A bent pipe:
1. add_sketch on XZ with offset -60, a circle at [0, 40] radius 5 and a hole circle radius 4: the profile, drawn where
   the path starts and square to it.
2. sweep sketch-1 along [[0, -60, 40], [0, 0, 40], [0, 0, 100]], smooth false: 60 mm along +Y, then up.

A model cut in two for printing:
1. import_model the library model. Split it with plane { point: [0, 0, h / 2], normal: [0, 0, 1] }.
2. Give split a connector for matching pins and sockets and separate_plates to place the second half on another plate.
3. make_fit_test makes cropped samples with candidate clearances. Use apply_fit_clearance when the user reports a fit.

A name tag:
1. add_box 60 × 20 × 3; fillet its four vertical edges with radius 3.
2. add_text "Ada" size 10, height 1, on the top face ([0, 0, 3], [0, 0, 1]) with target_id the fillet.

Check a part meant for printing with studio_check_print (floating or sunk bodies, overlaps, overhangs, thin walls,
loose pieces), and a fit or a clearance with studio_measure (the gap between two bodies, or their overlap). As CAD
does, the check judges a thread as the plain cylinder it's cut on, so its ridges aren't counted as overhang or thin walls.
The check uses the saved print_setup unless overridden. Arrange a plate with arrange_plate, preserve specific body
positions with lock_plate_positions, and use set_filament_slots to map its body colors before Bambu-compatible export.

For a design someone will want to change, set_parameter names its key numbers, each with its unit (wall = 2 mm,
hole_d = 5 mm, holes = 6 with unit none) and set_expression makes features follow them (width = wall * 2 + 30 mm):
one change to a parameter then changes them all. Formulas know units: a length field takes a length, a count a plain
number, and a bare number added to a length is in the design's display_units, so write units in (30 mm) to be sure.

Look at the result with studio_view_design as you go: iso, front, back, left, right, top and bottom. Check bottom before
saving something to print: it shows what the print stands on.

## Print profiles

A profile's print_profile in studio_get_design contains the slicer settings for its plates. Each visible, populated
profile becomes a separate 3MF. Pass profile_id to studio_set_print_profile (profile-1 by default). Start from a preset, change settings by
Bambu Studio's key names, and say why in reason, which the person reads. Presets (for a 0.4 mm nozzle; the slicer's
own preset for the printer covers what they leave out):

- standard: everyday parts (0.2 mm, 2 walls, 15% grid). fine: figures, miniatures, small text (0.12 mm, 3 walls).
- draft: fast prototypes (0.28 mm, 10%). strong: brackets, mounts, hooks, gears (5 walls, 35% gyroid; PETG, ABS, ASA, PA).
- outdoor: sun and rain (4 walls, 25%, brim; ASA or PETG). water: planters, trays, bath parts (4 walls, 6 top and
  bottom layers; PETG; never claim food safety). toy: sturdy toys (4 walls, 20%; PLA or PETG).
- flexible: TPU bumpers and grips. heat: car interiors, motors, lamps (ASA, ABS, PC). vase: one continuous wall,
  one body per plate. smooth: signs and lids with an ironed top.

Choose from what the design is for: the user's requests, and the descriptions of the models it was made from
(made_from in studio_get_design). Prefer the person's slicer and printer when they're known, and keep the material in
step with the filament slots. Speeds (initial_layer_speed, outer_wall_speed, inner_wall_speed, sparse_infill_speed, in
mm/s) reach only Bambu Studio and the slicers built on it. profile_checks lists what to tell the person, such as a material that doesn't suit the
preset or settings their slicer won't take from a 3MF. studio_save_to_library with model_id adds the included profiles
to one of the user's models.
`;
