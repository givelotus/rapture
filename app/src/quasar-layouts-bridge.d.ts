// Temporary type bridge keeping Vue's `$q` augmentation visible for Wave 4 layout files
// (`MainLayout.vue`, `ChatLayout.vue`, `ForumLayout.vue`) now that all Wave 3A/3B `.ts`
// modules have dropped `quasar` imports. Delete in Wave 5 when `quasar` is uninstalled.
import type {} from 'quasar'
