export const profileStyles = {
  custom: "",
  anime: "anime illustration, expressive character design, clean line art, cinematic lighting",
  adventure: "cinematic adventure scene, environmental storytelling, dramatic lighting, dynamic composition",
  realistic: "professional editorial photograph, realistic anatomy, natural skin texture, physically plausible lighting, natural colors",
};

export function applyProfile(prompt: string, profile: keyof typeof profileStyles): string {
  return [prompt, profileStyles[profile]].filter(Boolean).join(", ");
}
