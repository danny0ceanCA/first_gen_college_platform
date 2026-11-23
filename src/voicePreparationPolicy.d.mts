export const voicePreparationTtlMs:number;
export function voicePreparationEligible(input:{authenticated:boolean;subject?:string;entry:{onboarding?:boolean;mode?:string;profile?:{id?:string}}|null;family:{cloud:boolean;loading:boolean;error:unknown;students:{id:string}[]}}):boolean;
