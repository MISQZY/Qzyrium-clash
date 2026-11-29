export function revealDisclosureContents(element: HTMLElement): void {
  const animatedDisclosures: HTMLDetailsElement[] = []
  let disclosure = element.closest('details')
  while (disclosure) {
    if (disclosure.classList.contains('settings-disclosure')) {
      disclosure.dataset.instantReveal = ''
      animatedDisclosures.push(disclosure)
    }
    disclosure.open = true
    disclosure = disclosure.parentElement?.closest('details') ?? null
  }

  if (animatedDisclosures.length === 0) return

  // Apply the expanded layout before the caller focuses or scrolls to the target.
  element.getBoundingClientRect()
  for (const disclosure of animatedDisclosures) delete disclosure.dataset.instantReveal
}
