import { X } from 'lucide-react'
import { useFestive } from './festiveStore'
import { FestiveArt } from './FestiveArt'
import './festive.css'

// The greeting card itself. Also used by the admin page to preview a theme.
export const FestiveBannerView = ({ celebration, onClose }) => (
  <section className="festive-banner" aria-label={`${celebration.name} greeting`}>
    <div className="festive-banner-art">
      {celebration.artwork_url ? <img src={celebration.artwork_url} alt="" loading="lazy" /> : <FestiveArt theme={celebration.theme} />}
    </div>
    <div className="festive-banner-text">
      <strong>{celebration.greeting_title}</strong>
      <span>{celebration.greeting_message}</span>
    </div>
    {onClose && (
      <button type="button" className="festive-banner-close" onClick={onClose} aria-label={`Close ${celebration.name} greeting`}>
        <X size={18} aria-hidden="true" />
      </button>
    )}
  </section>
)

// A greeting at the top of the dashboard. Hidden when nothing is on, or after the person closes it.
const FestiveBanner = () => {
  const { active, bannerDismissed, dismiss } = useFestive()
  if (!active || bannerDismissed) return null
  return <FestiveBannerView celebration={active} onClose={dismiss} />
}

export default FestiveBanner
