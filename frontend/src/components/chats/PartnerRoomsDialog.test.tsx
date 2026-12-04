import i18next from "i18next";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import en from "../../i18n/locales/en.json";
import type { PartnerRoom } from "../../api/chats";
import { PartnerRoomRow } from "./PartnerRoomsDialog";

const i18n = i18next.createInstance();
// As the app sets it up (src/i18n): React escapes what's rendered, so i18next doesn't.
await i18n.init({
  lng: "en",
  defaultNS: "app",
  resources: { en: { app: en.app } },
  interpolation: { escapeValue: false },
});

const room: PartnerRoom = {
  id: "r1",
  name: "General",
  description: null,
  member_count: 3,
  instance: { name: "Workshop", origin: "http://workshop.lan" },
  chat_id: null,
};

const render = (shown: PartnerRoom) =>
  renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <PartnerRoomRow room={shown} joining={false} disabled={false} onJoin={() => {}} onOpen={() => {}} />
    </I18nextProvider>,
  );

describe("PartnerRoomRow", () => {
  it("names its host by name and address in its Join and Open labels, so two hosts of one name are told apart", () => {
    expect(render(room)).toContain('aria-label="Join General on Workshop (http://workshop.lan)"');
    expect(render({ ...room, chat_id: "c1" })).toContain('aria-label="Open General on Workshop (http://workshop.lan)"');
  });
});
