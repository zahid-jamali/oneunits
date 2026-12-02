import useMediaUrl from '../hooks/useMediaUrl'

export default function Avatar({ profile, size = 'w-10 h-10', text = 'text-lg' }) {
  const initial = (profile?.displayName || profile?.email || '?')[0]?.toUpperCase()
  const src = useMediaUrl(profile?.avatarUrl)
  if (src) {
    return <img src={src} alt={profile.displayName || ''} referrerPolicy="no-referrer" className={`${size} rounded-full object-cover flex-shrink-0 bg-paint-surface`} />
  }
  return (
    <div className={`${size} rounded-full bg-paint-primary/20 flex items-center justify-center flex-shrink-0`}>
      <span className={`text-paint-primary font-semibold ${text}`}>{initial}</span>
    </div>
  )
}
