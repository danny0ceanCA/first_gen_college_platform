export function resolveScope(scope:unknown,students:{id:string}[]):string|null|undefined;
export function beforeScopeRequest<T extends {role:string}>(turns:T[]):T[];
export function openingVoiceScope(scope:{id:string|null;confirmed:boolean},visibleId:string,chosenId?:string):{id:string|null;confirmed:boolean};
