import { createContext, useContext } from 'react';

/**
 * Shared form controls, buttons and dialogs render at the comfortable public-site size by default.
 * The admin panel wraps itself in <Density.Provider value="compact"> to get tighter versions of the same components.
 */
export type DensityMode = 'comfortable' | 'compact';
export const Density = createContext<DensityMode>('comfortable');
export const useCompact = () => useContext(Density) === 'compact';
