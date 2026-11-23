// oneUnit logo: mark + wordmark (generated from logo.jpg by scripts/generate-icons.mjs)
export default function Brand({ subtitle, size = 'md' }) {
  const mark = size === 'lg' ? 'h-20' : 'h-14'
  return (
    <div className="flex flex-col items-center text-center select-none">
      <img src="/brand/mark.png" alt="" className={`${mark} w-auto drop-shadow-[0_0_18px_rgba(0,212,170,0.25)]`} draggable="false" />
      <img src="/brand/wordmark.png" alt="oneUnit" className="h-6 w-auto mt-3" draggable="false" />
      {subtitle && <p className="text-paint-textMuted mt-3 text-sm">{subtitle}</p>}
    </div>
  )
}
