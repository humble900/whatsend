export function contactListNames(metadata:Record<string,unknown>|null|undefined):string[]{
 const values=[metadata?._listName,...(Array.isArray(metadata?._listNames)?metadata._listNames:[])];
 return [...new Set(values.filter((value):value is string=>typeof value==="string"&&value.trim().length>0).map(value=>value.trim()))];
}
export function csvCell(input:unknown){
 let value=String(input??"");
 if(/^[\s]*[=+@-]/.test(value)||/^[\t\r\n]/.test(value))value="'"+value;
 return '"'+value.replace(/"/g,'""')+'"';
}
export function vcardText(value:string){return value.replace(/\\/g,"\\\\").replace(/\r?\n/g,"\\n").replace(/;/g,"\\;").replace(/,/g,"\\,");}
