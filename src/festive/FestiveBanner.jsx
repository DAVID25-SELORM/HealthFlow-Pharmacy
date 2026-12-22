import { X } from 'lucide-react'
import { useFestive } from './festiveStore'
import { FestiveArt } from './FestiveArt'
import './festive.css'

// A greeting at the top of the dashboard. Hidden when nothing is on, or after the person closes it.
const FestiveBanner = () => {
  const { active, bannerDismissed, dismiss } = useFestive()
  if (!active || bannerDismissed) return null
  return (
    <section className="festive-banner" aria-label={`${active.name} greeting`}>
      <div className="festive-banner-art">
        {active.artwork_url ? <img src={active.artwork_url} alt="" loading="lazy" /> : <FestiveArt theme={active.theme} />}
      </div>
      <div className="festive-banner-text">
        <strong>{active.greeting_title}</strong>
        <span>{active.greeting_message}</span>
      </div>
      <button type="button" className="festive-banner-close" onClick={dismiss} aria-label={`Close ${active.name} greeting`}>
        <X size={18} aria-hidden="true" />
      </button>
    </section>
  )
}

export default FestiveBanner
