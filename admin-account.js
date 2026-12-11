var mcSourceFiles=[],
    mcCloudId=null,
    mcCloudLoading=false,
    mcCloudSaving=false;

// ==========================================
// CALCULOS FINANCIEROS
// ==========================================

function mcCalculate(text){

 const sep=detectSepA(text),
 lines=text.split(/\r?\n/).filter(l=>l.trim());

 if(lines.length<2)
  throw new Error('El CSV no tiene movimientos.');

 const h=smartSplitA(lines[0],sep)
  .map(x=>x.toLowerCase().replace(/\s+/g,''));

 const col=(...names)=>
  names.map(n=>h.indexOf(n)).find(i=>i>=0)??-1;

 const iR=col('reason','tipo','type'),
 iA=col('amount','monto','importe'),
 iT=col('time','fecha','date','datetime'),
 iInv=col('investorname','investor','inversor','name','usuario');

 if([iR,iA,iT,iInv].some(i=>i<0))
  throw new Error('Usa un CSV consolidado con fecha, tipo, monto y nombre del inversor.');

 const norm=x=>(x||'').toUpperCase()
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g,'')
  .replace(/\s+/g,' ').trim();

 const manager=norm(MANAGER_CSV_NAME);

 const rows=lines.slice(1).map(l=>{
  const c=smartSplitA(l,sep);

  return {
   reason:(c[iR]||'').toLowerCase().replace(/\s+/g,''),
   amount:parseNumA(c[iA]),
   date:parseDateA(c[iT]),
   manager:norm(c[iInv])===manager
  };

 }).filter(r=>r.date);

 if(!rows.length)
  throw new Error('No hay fechas válidas.');

 const feeTypes={
  performancefee:'perf',
  managementfee:'mgmt',
  depositfee:'dep'
 };

 const actual=rows.some(
  r=>r.manager&&feeTypes[r.reason]&&r.amount>0
 );

 const managerFound=rows.some(r=>r.manager);

 const monthly={};

 let totalPerf=0,
 totalMgmt=0,
 totalDep=0,
 totalWith=0;

 for(const r of rows){

  const type=feeTypes[r.reason];

  let category=null,value=0;

  if(type&&(actual?
   r.manager&&r.amount>0:
   !r.manager&&r.amount<0)){

   category=type;
   value=Math.abs(r.amount);
  }

  if(['withdrawal','retiro'].includes(r.reason)&&r.manager){
   category='with';
   value=Math.abs(r.amount);
  }

  if(!category)continue;

  const mk=r.date.getFullYear()+'-'+
   String(r.date.getMonth()+1).padStart(2,'0');

  monthly[mk]??={
   perf:0,
   mgmt:0,
   dep:0,
   with:0
  };

  monthly[mk][category]+=value;
 }

 for(const m of Object.values(monthly)){
  totalPerf+=m.perf;
  totalMgmt+=m.mgmt;
  totalDep+=m.dep;
  totalWith+=m.with;
 }

 const totalFees=totalPerf+totalMgmt+totalDep;

 return {
  totalPerf,
  totalMgmt,
  totalDep,
  totalWith,
  totalFees,
  balance:totalFees-totalWith,
  monthly,
  monthKeys:Object.keys(monthly).sort(),
  actual,
  managerFound,
  dataAsOf:new Date(
   rows.reduce(
    (latest,r)=>Math.max(latest,r.date.getTime()),0
   )
  ).toISOString()
 };
}

// ==========================================
// ESTRUCTURA CSV VANTAGE
// ==========================================

const mcHeaders=[
 'Id',
 'Reason',
 'InvestmentId',
 'InvestorName',
 'ManagerId',
 'ManagerName',
 'ManagerConfiguration',
 'Currency',
 'Amount',
 'AmountProfit',
 'RolloverId',
 'RequestId',
 'PlatformPositionId',
 'PlatformOperationId',
 'Time',
 'Comment',
 'CounterpartyLogin',
 'CounterpartyServerId',
 'CounterpartyServerName'
];

const mcFields=[
 'transaction_id',
 'reason',
 'investment_id',
 'investor_name',
 'manager_id',
 'manager_name',
 'manager_configuration',
 'currency',
 'amount',
 'amount_profit',
 'rollover_id',
 'request_id',
 'platform_position_id',
 'platform_operation_id',
 'transaction_time',
 'comment',
 'counterparty_login',
 'counterparty_server_id',
 'counterparty_server_name'
];

// ==========================================
// VALIDACION Y LECTURA DEL CSV
// ==========================================

function mcParseTransactions(text){

 const cleanText=text.replace(/^\uFEFF/,'');

 const sep=detectSepA(cleanText);

 const lines=cleanText
  .split(/\r?\n/)
  .filter(l=>l.trim());

 if(lines.length<2){
  throw new Error('El CSV no contiene transacciones.');
 }

 const headers=smartSplitA(lines[0],sep)
  .map(x=>x.trim().toLowerCase());

 const indexes=mcHeaders.map(
  h=>headers.indexOf(h.toLowerCase())
 );

 if(indexes.some(i=>i<0)){
  throw new Error('Formato CSV de Vantage no reconocido.');
 }

 const transactions=new Map();

 for(const line of lines.slice(1)){

  const values=smartSplitA(line,sep);

  if(values.length!==headers.length){
   throw new Error('El CSV contiene una fila inválida.');
  }

  const row={};

  mcFields.forEach((field,i)=>{

   const value=values[indexes[i]];

   row[field]=value==null||value.trim()===''
    ?null:value;

  });

  if(!/^\d+$/.test(row.transaction_id||'')){
   throw new Error('ID de transacción inválido.');
  }

  if(!row.reason||!row.transaction_time){
   throw new Error('Transacción sin tipo o fecha.');
  }

  if(!parseDateA(row.transaction_time)){
   throw new Error(
    'Fecha inválida en transacción '+row.transaction_id
   );
  }

  if(transactions.has(row.transaction_id)){
   throw new Error(
    'El CSV contiene ID duplicados: '+row.transaction_id
   );
  }

  transactions.set(row.transaction_id,row);
 }

 if(!transactions.size){
  throw new Error('No hay transacciones válidas.');
 }

 return [...transactions.values()];
}

// ==========================================
// RECONSTRUIR CSV DESDE SUPABASE
// ==========================================

function mcBuildCSV(rows){

 const escapeCSV=value=>{

  const s=String(value??'');

  return /[",\r\n]/.test(s)
   ?'"'+s.replace(/"/g,'""')+'"'
   :s;
 };

 return [
  mcHeaders.join(','),
  ...rows.map(row=>
   mcFields.map(
    field=>escapeCSV(row[field])
   ).join(',')
  )
 ].join('\n');
}

// ==========================================
// IMPORTACION INCREMENTAL
// ==========================================

async function mcSaveCloud(text,name){

 if(mcCloudSaving){
  throw new Error('Hay otra carga en curso.');
 }

 if(mcCloudLoading){
  throw new Error(
   'Hay una sincronización en curso. Intenta nuevamente.'
  );
 }

 mcCloudSaving=true;

 try{

  const rows=mcParseTransactions(text);

  const batchSize=500;

  let processed=0;
  let inserted=0;

  $('mcSyncStatus').textContent=
   'Importando '+rows.length+' transacciones…';

  for(let i=0;i<rows.length;i+=batchSize){

   const batch=rows.slice(i,i+batchSize);

   const {data,error}=await db
    .from('rc_manager_transactions')
    .upsert(batch,{
     onConflict:'transaction_id',
     ignoreDuplicates:true
    })
    .select('transaction_id');

   if(error){

    console.error('Error importando:',error);

    throw new Error(
     'Error de Supabase: '+error.message+
     '. Puedes volver a cargar el archivo sin duplicar movimientos.'
    );
   }

   inserted+=(data||[]).length;
   processed+=batch.length;

   $('mcSyncStatus').textContent=
    'Procesadas '+processed+' de '+rows.length+
    ' · Nuevas: '+inserted;
  }

  console.info('Importación completada',{
   archivo:name,
   procesadas:processed,
   nuevas:inserted,
   existentes:processed-inserted
  });

 }catch(e){

  $('mcSyncStatus').textContent=e.message;

  throw e;

 }finally{

  mcCloudId=null;
  mcCloudSaving=false;
 }

 await mcLoadCloud();
}

// ==========================================
// SINCRONIZACION DEL HISTORIAL COMPLETO
// ==========================================

async function mcLoadCloud(){

 if(mcCloudLoading||mcCloudSaving)return;

 mcCloudLoading=true;

 try{

  const {count,error:countError}=await db
   .from('rc_manager_transactions')
   .select('transaction_id',{
    count:'exact',
    head:true
   });

  if(countError)throw countError;

  if(!count){

   mcCloudId=null;

   $('mcSyncStatus').textContent=
    'Sin transacciones guardadas.';

   return;
  }

  const version=String(count);

  if(mcCloudId===version)return;

  $('mcSyncStatus').textContent=
   'Sincronizando historial completo…';

  const rows=[];

  const pageSize=500;

  let lastId=null;

  while(true){

   let query=db
    .from('rc_manager_transactions')
    .select(mcFields.join(','))
    .order('transaction_id',{
     ascending:true
    })
    .limit(pageSize);

   if(lastId!==null){

    query=query.gt(
     'transaction_id',
     lastId
    );
   }

   const {data,error}=await query;

   if(error)throw error;

   if(!data||!data.length)break;

   rows.push(...data);

   lastId=data[data.length-1].transaction_id;

   $('mcSyncStatus').textContent=
    'Sincronizando '+rows.length+
    ' de '+count+' transacciones…';
  }

  const {
   count:finalCount,
   error:finalError
  }=await db
   .from('rc_manager_transactions')
   .select('transaction_id',{
    count:'exact',
    head:true
   });

  if(finalError)throw finalError;

  if(rows.length!==count||finalCount!==count){

   throw new Error(
    'El historial cambió durante la sincronización. Reintentando…'
   );
  }

  const csv=mcBuildCSV(rows);

  const result=mcCalculate(csv);

  mcProcessCSV(csv);

  lastConsolidatedCSV=csv;

  mcCloudId=version;

  $('mcSyncStatus').textContent=
   rows.length.toLocaleString('es-PA')+
   ' transacciones · Datos hasta '+
   new Date(result.dataAsOf).toLocaleString(
    'es-PA',{
     timeZone:'America/Panama'
    }
   );

 }catch(e){

  console.error(
   'Error sincronizando Mi cuenta:',e
  );

  $('mcSyncStatus').textContent=
   e.message||'Error de sincronización.';

 }finally{

  mcCloudLoading=false;
 }
}

// ==========================================
// SINCRONIZACION AUTOMATICA
// ==========================================

setInterval(()=>{

 if(
  !document.hidden&&
  $('appScreen').style.display==='block'
 ){
  mcLoadCloud();
 }

},30000);

document.addEventListener('visibilitychange',()=>{

 if(
  !document.hidden&&
  $('appScreen').style.display==='block'
 ){
  mcLoadCloud();
 }

});

window.addEventListener('online',()=>{

 if($('appScreen').style.display==='block'){
  mcLoadCloud();
 }

});
