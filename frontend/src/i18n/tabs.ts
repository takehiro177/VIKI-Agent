/** The list of all tabs (`components/Sessions/TabList.tsx`) and Ctrl+K's open chats
 * (`components/Search/SearchPalette.tsx`). */

import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "tabs.all": "All {count}",
    "tabs.all_label": "All {count} tabs",
    "tabs.nothing_new": "Nothing new",
    "tabs.close_one": "Close the one with nothing new",
    "tabs.close_many": "Close the {count} with nothing new",
    "tabs.open_chats": "Open chats",
  },
});
