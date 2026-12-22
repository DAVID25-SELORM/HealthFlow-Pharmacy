import { useFestive } from './festiveStore'
import { FestiveArt } from './FestiveArt'
import './festive.css'

// A short greeting on the sign-in page, shown whenever a celebration is on.
const FestiveLoginGreeting = () => {
  const { active } = useFestive()
  if (!active) return null
  return (
    <div className="festive-login" role="note">
      <span className="festive-login-art"><FestiveArt theme={active.theme} /></span>
      <span><strong>{active.greeting_title}</strong> {active.greeting_message}</span>
    </div>
  )
}

export default FestiveLoginGreeting
