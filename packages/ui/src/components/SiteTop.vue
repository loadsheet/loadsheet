<script setup lang="ts">
import Logo from "./Logo.vue";
import ThemeToggle from "./ThemeToggle.vue";
import { useRouter } from "vue-router";
import { usePickReport } from "../lib/open";

const pickReport = usePickReport();
// Only loadsheet.dev registers the MCP check and the skill pack reviews; the CLI's page has neither.
const router = useRouter();
const mcp = router.hasRoute("mcp");
const skills = router.hasRoute("skills");
</script>

<template>
  <header class="site w">
    <RouterLink :to="{ name: 'home' }" class="home-link" aria-label="loadsheet home"
      ><Logo :size="22" word
    /></RouterLink>
    <nav aria-label="Site">
      <button type="button" class="nav-link" @click="pickReport">Open a report</button>
      <RouterLink v-if="skills" class="nav-link" :to="{ name: 'skills' }">Skills</RouterLink>
      <RouterLink v-if="mcp" class="nav-link" :to="{ name: 'mcp' }">MCP</RouterLink>
      <a class="nav-link" href="https://github.com/words-with-agents/loadsheet">GitHub</a>
      <ThemeToggle />
    </nav>
  </header>
</template>
