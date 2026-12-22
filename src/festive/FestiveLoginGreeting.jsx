import { useFestive } from './festiveStore'
import { FestiveArt } from './FestiveArt'
import './festive.css'

// A short greeting on the sign-in page, shown whenever a celebration is on.
export const FestiveLoginGreetingView = ({ celebration: active }) => (
    <div className="festive-login" role="note">
      <span className="festive-login-art">{active.artwork_url ? <img src={active.artwork_url} alt="" /> : <FestiveArt theme={active.theme} />}</span>
      <span><strong>{active.greeting_title}</strong> {active.greeting_message}</span>
    </div>
)

const FestiveLoginGreeting = () => {
  const { active } = useFestive()
  return active ? <FestiveLoginGreetingView celebration={active} /> : null
}

export default FestiveLoginGreeting
