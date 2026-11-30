import cms from "vite-hub/cms";
import { defineContent } from "vite-hub/content";
import { docsCollection } from "vite-hub/docs";

// The ViteHub Console edits the docs pages: a save commits to a draft branch of the repository and a
// publish opens a pull request. The pages live in apps/site/content, so the store's root is apps/site.
// Both sign in to GitHub as the loadsheet CMS GitHub App (VITEHUB_GITHUB_APP_ID and VITEHUB_GITHUB_PRIVATE_KEY
// on the Worker).
export default defineContent({
  extends: [cms, { repo: "words-with-agents/loadsheet", root: "apps/site", publish: "pr" }],
  collections: { docs: docsCollection() },
  // The repository is public, so anyone reads published pages.
  access: "public",
  // Drafts, saves and publishes come only from the Console, with a request signed for a member of the linked project.
  authorize: ({ user }) => Boolean(user),
});
