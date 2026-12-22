import { useFestive } from './festiveStore'
import './festive.css'

// A thin decorative strip along the top edge of the screen. It never blocks clicks.
const FestiveRibbon = () => {
  const { active } = useFestive()
  if (!active) return null
  return <div className="festive-ribbon" aria-hidden="true" />
}

export default FestiveRibbon
