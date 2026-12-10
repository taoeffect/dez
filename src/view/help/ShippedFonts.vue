<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { mountShippedFontCards } from './shippedFontCards'

// The cards of the fonts that Dez ships, on the Fonts page of Help
// (shippedFontCards.ts). `cover` is the Help panel, which the zoom of a
// card covers. A switch of the page unmounts this component, and the
// destroy of the view closes an open zoom of it.
const props = defineProps<{ cover: HTMLElement }>()

const host = ref<HTMLElement | null>(null)
let destroyCards: (() => void) | null = null

onMounted(() => {
  if (host.value) destroyCards = mountShippedFontCards(host.value, props.cover)
})

onUnmounted(() => {
  destroyCards?.()
  destroyCards = null
})
</script>

<template>
  <div ref="host" class="shipped-fonts" />
</template>
