import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { emojiAsset, emojiParts, flagCode } from '../lib/emoji'

const loadedEmojiUrls = new Set<string>()
const failedEmojiUrls = new Set<string>()

const EmojiGlyph = memo(function EmojiGlyph({ emoji }: { emoji: string }) {
  const src = emojiAsset(emoji)
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>(() =>
    loadedEmojiUrls.has(src) ? 'ready' : failedEmojiUrls.has(src) ? 'failed' : 'loading'
  )
  const imageRef = useRef<HTMLImageElement>(null)
  useLayoutEffect(() => {
    if (state !== 'loading') return
    const image = imageRef.current
    if (image?.complete && image.naturalWidth > 0) {
      if (loadedEmojiUrls.size >= 500) loadedEmojiUrls.clear()
      loadedEmojiUrls.add(src)
      setState('ready')
    }
  }, [src, state])

  return <span className={`name-emoji name-emoji-${state}`} role="img" aria-label={emoji} data-fallback={flagCode(emoji)}>
    <span className="name-emoji-native" aria-hidden="true">{emoji}</span>
    {state !== 'failed' && <img ref={imageRef} src={src} alt="" aria-hidden="true" loading="lazy" decoding="async" referrerPolicy="no-referrer"
      onLoad={() => {
        if (loadedEmojiUrls.size >= 500) loadedEmojiUrls.clear()
        loadedEmojiUrls.add(src)
        setState('ready')
      }}
      onError={() => {
        if (failedEmojiUrls.size >= 500) failedEmojiUrls.clear()
        failedEmojiUrls.add(src)
        setState('failed')
      }} />}
  </span>
})

/** Keep original Unicode in labels, selection keys and copied text. */
export const EmojiText = memo(function EmojiText({ text }: { text: string }) {
  const parts = useMemo(() => emojiParts(text), [text])
  return <>{parts.map((part, index) => part.emoji ? <EmojiGlyph key={`${index}:${part.text}`} emoji={part.text} /> : part.text)}</>
})
