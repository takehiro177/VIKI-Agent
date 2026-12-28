/** The app-wide notice that an update brought new vault files or team Bot text
 * (`components/Shell/VaultUpdateNotice.tsx`). */

import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "vault_updates.files": "VIKI Agent has newer files for this vault (version {version}).",
    "vault_updates.files_hand_built":
      "VIKI Agent's vault files changed in version {version}. Compare them with yours before you take any.",
    "vault_updates.bots": "The text of {count} team Bots differs from this version's.",
    "vault_updates.bots.one": "The text of {count} team Bot differs from this version's.",
    "vault_updates.review_files": "Review files",
    "vault_updates.review_chat": "Review in a chat",
    "vault_updates.review_bots": "Review Bot text",
    "vault_updates.dismiss": "Dismiss until the next version",
  },
});
