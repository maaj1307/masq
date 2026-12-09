// Procedural backdrops. Rendered entirely in a shader — no image files.
// style: 0 = studio (radial light), 1 = aurora (flowing bands), 2 = soft mesh gradient

export const SCENES = Object.freeze({
  studio: { label: 'Studio', style: 0, colors: ['#34303B', '#0D0C10', '#4A4453'] },
  midnight: { label: 'Midnight', style: 0, colors: ['#232A4D', '#06070D', '#3A4580'] },
  dusk: { label: 'Dusk', style: 2, colors: ['#FF9C7A', '#C86DD7', '#3C2C78'] },
  aurora: { label: 'Aurora', style: 1, colors: ['#061021', '#2EE6A6', '#7B5CFF'] },
  butter: { label: 'Butter', style: 2, colors: ['#FFE6A3', '#FFB86B', '#FFF3D6'] },
  caramel: { label: 'Caramel', style: 2, colors: ['#F6D9A6', '#E2A66E', '#FFF0D9'] },
  mint: { label: 'Mint', style: 2, colors: ['#D9F6CF', '#94D8A9', '#F3FFE8'] },
  sky: { label: 'Sky', style: 2, colors: ['#BEE1FF', '#E6D4FF', '#FFFFFF'] },
});

// Backgrounds a user can pick for costume lenses (or no lens).
export const BACKGROUND_CHOICES = Object.freeze([
  { id: 'camera', label: 'Camera' },
  { id: 'blur', label: 'Blur' },
  { id: 'studio', label: 'Studio' },
  { id: 'midnight', label: 'Midnight' },
  { id: 'dusk', label: 'Dusk' },
  { id: 'aurora', label: 'Aurora' },
  { id: 'custom', label: 'Your photo or video' },
  { id: 'green', label: 'Green screen' },
]);

export const GRADES = Object.freeze(['none', 'mono', 'sepia', 'cinematic', 'warm', 'cool']);
