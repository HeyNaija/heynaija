import { searchNameOf } from './school-names.js'

// Words a school's name, town or landmark may not have (docs/adr/0052), now that
// members change each other's entries. Short on purpose: only words that are never
// part of a real school or place in Nigeria, compared as whole words after the name
// is written out (searchNameOf), so "Ode Remo" or "Yeye Oba" are never caught.
// Moderators handle the rest through Report this school.
const BLOCKED = new Set([
  // English
  'fuck', 'fucking', 'fucker', 'fuckers', 'motherfucker', 'shit', 'shitty', 'bullshit', 'bitch', 'bitches', 'bastard',
  'cunt', 'dickhead', 'pussy', 'whore', 'whores', 'slut', 'sluts', 'asshole', 'arsehole', 'wanker', 'twat',
  'nigger', 'niggers', 'nigga', 'niggas', 'faggot', 'faggots', 'fag', 'retard', 'retarded', 'rapist', 'rapists',
  'porn', 'porno',
  // Nigerian insults
  // Not "olodo": Olodo is a part of Ibadan, with a college of education named after it.
  'ashawo', 'ashawos', 'olosho', 'oloshi', 'werey', 'mumu', 'mumus', 'mugu', 'mugus',
])

/** Whether `text` has a blocked word in it, as a whole word. */
export const hasBlockedWord = (text: string): boolean => searchNameOf(text).split(' ').some((word) => BLOCKED.has(word))
