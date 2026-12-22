import { createContext, useContext } from 'react'

export const FestiveContext = createContext({ active: null, bannerDismissed: false, dismiss: () => {} })

// The celebration on right now (or null) plus banner controls.
export const useFestive = () => useContext(FestiveContext)
