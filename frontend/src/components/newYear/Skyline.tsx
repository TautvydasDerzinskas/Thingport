import type { SxProps, Theme } from "@mui/material/styles";
import Box from "@mui/material/Box";

/** Rooftops made of what comes off a printer: printers at work, a boat, a vase, a castle, a spool. The illustration's
 *  own colours, the same in both themes. */
export default function Skyline({ sx }: { sx?: SxProps<Theme> }) {
  return (
    <Box component="svg" viewBox="0 0 760 112" preserveAspectRatio="xMidYMax slice" aria-hidden sx={sx}>
      <path
        fill="#17194a"
        d="M0 112V72H34V56H70V80H112V44H128V34H142V44H160V112ZM280 112V60H330V46H372V66H420V112ZM560 112V58H610V76H660V112Z"
      />
      <g fill="#090b22">
        <path d="M0 92H760V112H0Z" />
        <path d="M22 92V30H98V92H90V38H30V92ZM28 54H92V60H28ZM52 50H68V68L60 74 52 68Z" />
        <path d="M120 92 112 74H140V56H150V48H158V56H178V74H206L192 92Z" />
        <path d="M236 92Q226 74 240 62 248 54 243 44H273Q268 54 276 62 290 74 280 92Z" />
        <path d="M312 92V22H404V92H396V30H320V92ZM316 46H400V52H316ZM366 42H384V58L375 65 366 58Z" />
        <path d="M432 92V50H440V42H448V50H456V42H464V50H472V42H480V50H488V92Z" />
        <path d="M512 92A26 26 0 0 1 564 92ZM586 92V64H616V92ZM640 92V68H716V92Z" />
      </g>
      <circle cx="538" cy="82" r="8" fill="#2c3080" />
      <path
        fill="#ffd36e"
        d="M146 61H152V68H146ZM162 61H168V68H162ZM442 60H447V69H442ZM457 60H462V69H457ZM472 60H477V69H472ZM457 76H462V85H457Z"
      />
      <path fill="#ffd36e" opacity="0.6" d="M10 78H14V84H10ZM298 70H302V76H298ZM574 68H578V74H574Z" />
      <path fill="#00b800" d="M42 76H78V92H42Z" />
      <path stroke="#006e00" d="M42 80H78M42 84H78M42 88H78" />
      <path fill="#ff3d8b" d="M340 68H380V92H340Z" />
      <path stroke="#9c1550" d="M340 72H380M340 76H380M340 80H380M340 84H380M340 88H380" />
      <circle cx="60" cy="33.5" r="1.8" fill="#5be584" />
      <circle cx="358" cy="26" r="1.8" fill="#5be584" />
    </Box>
  );
}
