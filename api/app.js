// CoursePilot — Arabic-first multi-tenant LMS. Node, zero dependencies.
// Runs locally via server.js and on Vercel as a serverless function.
// State is in-memory + data.json locally; Vercel cold starts reset it —
// for durable production connect Vercel Blob / a database. Payments are TEST mode only.
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const DATA_FILE=process.env.COURSEPILOT_DATA||path.join(__dirname,'..','data.json');
let S={users:[],academies:[],courses:[],coupons:[],orders:[],enrollments:[],progress:{},quizAttempts:[],submissions:[],certificates:[],sessions:{},seq:1};
try{if(fs.existsSync(DATA_FILE))S=Object.assign(S,JSON.parse(fs.readFileSync(DATA_FILE,'utf8')))}catch(e){}
const save=()=>{try{fs.writeFileSync(DATA_FILE,JSON.stringify(S))}catch(e){}};
const id=p=>(p||'id')+(S.seq++);
const now=()=>new Date().toISOString();
const hash=p=>{const s=crypto.randomBytes(8).toString('hex');return s+':'+crypto.scryptSync(p,s,32).toString('hex')};
const verify=(p,h)=>{try{const[s,x]=h.split(':');return crypto.timingSafeEqual(Buffer.from(x,'hex'),crypto.scryptSync(p,s,32))}catch(e){return false}};
const clampPct=v=>Math.max(0,Math.min(100,Number(v)||0));

// ---------- domain helpers ----------
const academyOf=c=>S.academies.find(a=>a.id===c.academyId);
const memberOf=(a,uid)=>a&&a.members.find(m=>m.userId===uid);
const isStaff=(a,uid)=>{const m=memberOf(a,uid);return m&&(m.role==='owner'||m.role==='instructor')};
const enrolled=(uid,courseId)=>S.enrollments.some(e=>e.userId===uid&&e.courseId===courseId);
const allLessons=c=>c.sections.flatMap(s=>s.lessons.map(l=>({...l,sectionTitle:s.title})));
const allQuizzes=c=>c.sections.flatMap(s=>s.quizzes);
function progressOf(uid,c){const lessons=allLessons(c);const done=(S.progress[uid+':'+c.id]||[]).filter(x=>lessons.some(l=>l.id===x));
  return{completedLessons:done,totalLessons:lessons.length,percent:lessons.length?Math.round(done.length/lessons.length*100):0}}
function publicCourse(c,full){const base={id:c.id,academyId:c.academyId,title:c.title,description:c.description,price:c.price,currency:c.currency,published:c.published,sample:!!c.sample,
  academyName:(academyOf(c)||{}).name||'',lessonCount:allLessons(c).length,quizCount:allQuizzes(c).length,
  sections:c.sections.map(s=>({id:s.id,title:s.title,lessons:s.lessons.map(l=>full?l:{id:l.id,title:l.title}),
    quizzes:s.quizzes.map(q=>({id:q.id,title:q.title,questions:q.questions.map(x=>({q:x.q,choices:x.choices}))})),
    assignments:s.assignments}))};
  return base} // quiz correct answers are NEVER sent to clients
function gradeQuiz(quiz,answers){let correct=0;const detail=quiz.questions.map((q,i)=>{const ok=Number(answers&&answers[i])===q.answer;if(ok)correct++;return{question:q.q,correct:ok}});
  return{correct,total:quiz.questions.length,score:quiz.questions.length?Math.round(correct/quiz.questions.length*100):0,detail}}
// Study assistant: keyword matching over lesson text only (not external AI), with citation.
const STOP=new Set('ما هو هي في من إلى على أن إن أو و يا هل كيف لماذا متى أين هذا هذه ذلك مع عن بعد قبل عند لدى بين غير كل أي the a an is are what how why when where of in on to and or'.split(' '));
const tokens=t=>String(t||'').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu,' ').split(/\s+/).filter(w=>w.length>2&&!STOP.has(w));
function assistantAnswer(course,question){const qt=[...new Set(tokens(question))];let best=null;
  for(const l of allLessons(course)){const lt=tokens(l.title+' '+l.body);const hits=qt.filter(w=>lt.includes(w));
    if(hits.length&&(!best||hits.length>best.hits.length))best={lesson:l,hits}}
  if(!best)return{found:false,answer:'لم أجد إجابة في نصوص دروس هذا الكورس. جرّب كلمات من الدرس نفسه، أو اسأل المدرّب.',citation:null,method:'مطابقة كلمات مفتاحية داخل نصوص الدروس فقط (ليست ذكاءً اصطناعيًا خارجيًا)'};
  const sentences=String(best.lesson.body).split(/(?<=[.!؟?])\s+|\n+/).filter(Boolean);
  const excerpt=sentences.find(s=>best.hits.some(h=>s.toLowerCase().includes(h)))||sentences[0]||best.lesson.body.slice(0,300);
  return{found:true,answer:excerpt.trim(),citation:{lessonId:best.lesson.id,lessonTitle:best.lesson.title,sectionTitle:best.lesson.sectionTitle},
    matchedKeywords:best.hits,method:'مطابقة كلمات مفتاحية داخل نصوص الدروس فقط (ليست ذكاءً اصطناعيًا خارجيًا)'}}
function analytics(academyId){const courses=S.courses.filter(c=>c.academyId===academyId);const cids=new Set(courses.map(c=>c.id));
  const orders=S.orders.filter(o=>cids.has(o.courseId));const enr=S.enrollments.filter(e=>cids.has(e.courseId));
  return{academyId,courses:courses.length,publishedCourses:courses.filter(c=>c.published).length,orders:orders.length,
    revenueTestMode:Math.round(orders.reduce((a,o)=>a+o.total,0)*100)/100,enrollments:enr.length,certificates:S.certificates.filter(x=>cids.has(x.courseId)).length,
    perCourse:courses.map(c=>({courseId:c.id,title:c.title,enrollments:enr.filter(e=>e.courseId===c.id).length,
      revenueTestMode:Math.round(orders.filter(o=>o.courseId===c.id).reduce((a,o)=>a+o.total,0)*100)/100}))}}
const SAMPLE={title:'🧪 كورس تجريبي: أساسيات الشبكات (بيانات تجريبية قابلة للحذف)',description:'كورس عيّنة موسوم بوضوح للتجربة فقط، احذفه قبل الاستخدام الحقيقي.',price:500,currency:'EGP',
  sections:[{title:'القسم الأول: المفاهيم',lessons:[{title:'ما هي الشبكة؟',body:'الشبكة هي مجموعة أجهزة متصلة ببعضها لتبادل البيانات. يستخدم كل جهاز عنوان IP فريدًا للتواصل داخل الشبكة. البروتوكول هو مجموعة قواعد تنظم تبادل البيانات بين الأجهزة.'},
    {title:'نموذج OSI',body:'نموذج OSI يقسم الاتصال الشبكي إلى سبع طبقات. الطبقة الفيزيائية تنقل البتات عبر الوسيط، وطبقة الشبكة مسؤولة عن التوجيه وعناوين IP.'}],
    quizzes:[{title:'اختبار سريع',questions:[{q:'ما وظيفة عنوان IP؟',choices:['تعريف الجهاز على الشبكة','تسريع المعالج','حفظ الملفات'],answer:0},
      {q:'كم عدد طبقات نموذج OSI؟',choices:['خمس','سبع','عشر'],answer:1}]}],
    assignments:[{title:'واجب: اشرح طبقات OSI',prompt:'اكتب ملخصًا قصيرًا لطبقات OSI السبع بأسلوبك.'}]}]};

// ---------- HTTP API ----------
function json(res,code,obj){res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(obj))}
const pubUser=u=>({id:u.id,name:u.name,email:u.email,role:u.role});
async function handler(req,res){
  const url=new URL(req.url,'http://x');const p=url.pathname;
  let body='';for await(const c of req)body+=c;let b={};try{b=body?JSON.parse(body):{}}catch(e){return json(res,400,{error:'JSON غير صالح'})}
  const token=(req.headers.authorization||'').replace('Bearer ','');const me=S.users.find(u=>u.id===S.sessions[token]);
  const need=()=>{if(!me){json(res,401,{error:'سجّل الدخول أولًا'});return false}return true};
  const courseById=cid=>S.courses.find(c=>c.id===cid);
  const staffCourse=cid=>{const c=courseById(cid);if(!c){json(res,404,{error:'الكورس غير موجود'});return null}
    if(!isStaff(academyOf(c),me.id)&&me.role!=='superadmin'){json(res,403,{error:'غير مصرح: لست من فريق هذه الأكاديمية'});return null}return c};
  const learnerCourse=cid=>{const c=courseById(cid);if(!c){json(res,404,{error:'الكورس غير موجود'});return null}
    if(!enrolled(me.id,c.id)&&!isStaff(academyOf(c),me.id)&&me.role!=='superadmin'){json(res,403,{error:'غير مصرح: اشترك في الكورس أولًا'});return null}return c};
  try{
  if(p==='/api/verify'){const cert=S.certificates.find(x=>x.code===url.searchParams.get('code'));
    if(!cert)return json(res,404,{valid:false,error:'شهادة غير موجودة بهذا الكود'});
    const u=S.users.find(x=>x.id===cert.userId),c=courseById(cert.courseId);
    return json(res,200,{valid:true,code:cert.code,studentName:u?u.name:'',courseTitle:c?c.title:'',academyName:c?(academyOf(c)||{}).name:'',issuedAt:cert.issuedAt})}
  if(p==='/api/register'&&req.method==='POST'){if(!b.email||!b.password)return json(res,400,{error:'الإيميل وكلمة المرور مطلوبان'});
    if(S.users.some(u=>u.email===b.email))return json(res,409,{error:'الإيميل مسجل'});
    const u={id:id('u'),name:b.name||'مستخدم',email:b.email,pass:hash(b.password),role:S.users.length===0?'superadmin':'user'};S.users.push(u);
    const a={id:id('a'),name:b.academy||('أكاديمية '+(b.name||'جديدة')),ownerId:u.id,members:[{userId:u.id,role:'owner'}]};S.academies.push(a);
    const t=crypto.randomBytes(16).toString('hex');S.sessions[t]=u.id;save();return json(res,200,{token:t,user:pubUser(u),academy:a})}
  if(p==='/api/login'&&req.method==='POST'){const u=S.users.find(x=>x.email===b.email);if(!u||!verify(b.password||'',u.pass))return json(res,401,{error:'بيانات دخول غير صحيحة'});
    const t=crypto.randomBytes(16).toString('hex');S.sessions[t]=u.id;save();return json(res,200,{token:t,user:pubUser(u)})}
  if(p==='/api/bootstrap'){const mine=me?S.academies.filter(a=>memberOf(a,me.id)):[];
    const catalog=S.courses.filter(c=>c.published).map(c=>publicCourse(c,false));
    if(!me)return json(res,200,{user:null,catalog,note:'سجّل الدخول للاشتراك وإدارة أكاديميتك'});
    const myEnr=S.enrollments.filter(e=>e.userId===me.id).map(e=>{const c=courseById(e.courseId);return{...e,courseTitle:c?c.title:'',progress:c?progressOf(me.id,c):null}});
    return json(res,200,{user:pubUser(me),academies:mine,catalog,myCourses:S.courses.filter(c=>isStaff(academyOf(c),me.id)).map(c=>publicCourse(c,true)),
      enrollments:myEnr,certificates:S.certificates.filter(x=>x.userId===me.id),
      coupons:S.coupons.filter(x=>mine.some(a=>a.id===x.academyId&&isStaff(a,me.id)))})}
  if(!need())return;
  if(p==='/api/academies'&&req.method==='POST'){const a={id:id('a'),name:b.name||'أكاديمية جديدة',ownerId:me.id,members:[{userId:me.id,role:'owner'}]};
    S.academies.push(a);save();return json(res,200,{academy:a})}
  if(p==='/api/academies/invite'&&req.method==='POST'){const a=S.academies.find(x=>x.id===b.academyId);
    if(!a||!isStaff(a,me.id))return json(res,403,{error:'غير مصرح'});
    const u=S.users.find(x=>x.email===b.email);if(!u)return json(res,404,{error:'لا يوجد مستخدم بهذا الإيميل — يسجّل أولًا ثم ادعُه'});
    const role=['owner','instructor','student'].includes(b.role)?b.role:'student';
    const m=memberOf(a,u.id);if(m)m.role=role;else a.members.push({userId:u.id,role});save();return json(res,200,{academy:a})}
  if(p==='/api/courses'&&req.method==='POST'){const a=S.academies.find(x=>x.id===b.academyId);
    if(!a||!isStaff(a,me.id))return json(res,403,{error:'غير مصرح: إنشاء الكورسات لفريق الأكاديمية فقط'});
    const c={id:id('c'),academyId:a.id,title:b.title||'كورس جديد',description:b.description||'',price:Math.max(0,Number(b.price)||0),
      currency:b.currency||'EGP',published:false,sample:!!b.sample,sections:[],createdBy:me.id,createdAt:now()};
    S.courses.push(c);save();return json(res,200,{course:publicCourse(c,true)})}
  if(p==='/api/courses/sample'&&req.method==='POST'){const a=S.academies.find(x=>x.id===b.academyId);
    if(!a||!isStaff(a,me.id))return json(res,403,{error:'غير مصرح'});
    const c={id:id('c'),academyId:a.id,title:SAMPLE.title,description:SAMPLE.description,price:SAMPLE.price,currency:SAMPLE.currency,
      published:true,sample:true,createdBy:me.id,createdAt:now(),
      sections:SAMPLE.sections.map(s=>({id:id('s'),title:s.title,lessons:s.lessons.map(l=>({id:id('l'),...l})),
        quizzes:s.quizzes.map(q=>({id:id('q'),...q})),assignments:s.assignments.map(x=>({id:id('as'),...x}))}))};
    S.courses.push(c);save();return json(res,200,{course:publicCourse(c,true)})}
  if(p==='/api/course'){const c=courseById(url.searchParams.get('id'));if(!c)return json(res,404,{error:'الكورس غير موجود'});
    const full=enrolled(me.id,c.id)||isStaff(academyOf(c),me.id)||me.role==='superadmin';
    if(!c.published&&!full)return json(res,403,{error:'الكورس غير منشور'});
    return json(res,200,{course:publicCourse(c,full),enrolled:enrolled(me.id,c.id),progress:full?progressOf(me.id,c):null})}
  if(p==='/api/courses/update'&&req.method==='POST'){const c=staffCourse(b.courseId);if(!c)return;
    if(b.title!=null)c.title=b.title;if(b.description!=null)c.description=b.description;
    if(b.price!=null)c.price=Math.max(0,Number(b.price)||0);if(b.currency!=null)c.currency=b.currency;
    if(b.published!=null)c.published=!!b.published;save();return json(res,200,{course:publicCourse(c,true)})}
  if(p==='/api/courses/delete'&&req.method==='POST'){const c=staffCourse(b.courseId);if(!c)return;
    S.courses=S.courses.filter(x=>x.id!==c.id);save();return json(res,200,{ok:true})}
  if(p==='/api/courses/section'&&req.method==='POST'){const c=staffCourse(b.courseId);if(!c)return;
    const s={id:id('s'),title:b.title||'قسم جديد',lessons:[],quizzes:[],assignments:[]};c.sections.push(s);save();
    return json(res,200,{section:s,course:publicCourse(c,true)})}
  const sectionOf=c=>c.sections.find(s=>s.id===b.sectionId)||c.sections[0];
  if(p==='/api/courses/lesson'&&req.method==='POST'){const c=staffCourse(b.courseId);if(!c)return;const s=sectionOf(c);
    if(!s)return json(res,400,{error:'أضف قسمًا أولًا'});
    const l={id:id('l'),title:b.title||'درس جديد',body:b.body||''};s.lessons.push(l);save();return json(res,200,{lesson:l,course:publicCourse(c,true)})}
  if(p==='/api/courses/quiz'&&req.method==='POST'){const c=staffCourse(b.courseId);if(!c)return;const s=sectionOf(c);
    if(!s)return json(res,400,{error:'أضف قسمًا أولًا'});
    const questions=(b.questions||[]).filter(q=>q.q&&Array.isArray(q.choices)&&q.choices.length>1)
      .map(q=>({q:q.q,choices:q.choices,answer:Math.max(0,Math.min(q.choices.length-1,Number(q.answer)||0))}));
    if(!questions.length)return json(res,400,{error:'أضف سؤالًا واحدًا على الأقل باختيارات'});
    const q={id:id('q'),title:b.title||'اختبار',questions};s.quizzes.push(q);save();return json(res,200,{quizId:q.id,course:publicCourse(c,true)})}
  if(p==='/api/courses/assignment'&&req.method==='POST'){const c=staffCourse(b.courseId);if(!c)return;const s=sectionOf(c);
    if(!s)return json(res,400,{error:'أضف قسمًا أولًا'});
    const a={id:id('as'),title:b.title||'واجب',prompt:b.prompt||''};s.assignments.push(a);save();return json(res,200,{assignment:a,course:publicCourse(c,true)})}
  if(p==='/api/coupons'&&req.method==='POST'){const a=S.academies.find(x=>x.id===b.academyId);
    if(!a||!isStaff(a,me.id))return json(res,403,{error:'غير مصرح'});
    if(!b.code)return json(res,400,{error:'كود الكوبون مطلوب'});
    const cp={id:id('cp'),academyId:a.id,code:String(b.code).toUpperCase(),percent:clampPct(b.percent)};S.coupons.push(cp);save();
    return json(res,200,{coupon:cp})}
  if(p==='/api/checkout'&&req.method==='POST'){const c=courseById(b.courseId);if(!c)return json(res,404,{error:'الكورس غير موجود'});
    if(!c.published&&!isStaff(academyOf(c),me.id))return json(res,403,{error:'الكورس غير منشور'});
    const prev=S.orders.find(o=>o.userId===me.id&&o.courseId===c.id);
    if(prev)return json(res,200,{order:prev,alreadyEnrolled:true,note:'مشترك بالفعل — لم يتم إنشاء طلب مكرر (وضع دفع تجريبي)'});
    let discount=0,coupon=null;
    if(b.couponCode){coupon=S.coupons.find(x=>x.academyId===c.academyId&&x.code===String(b.couponCode).toUpperCase());
      if(!coupon)return json(res,400,{error:'كوبون غير صالح لهذه الأكاديمية'});discount=Math.round(c.price*coupon.percent)/100}
    const order={id:id('o'),userId:me.id,courseId:c.id,academyId:c.academyId,listPrice:c.price,discount,
      total:Math.round((c.price-discount)*100)/100,currency:c.currency,couponCode:coupon?coupon.code:null,
      mode:'test',idempotencyKey:b.idempotencyKey||null,createdAt:now()};
    S.orders.push(order);S.enrollments.push({id:id('e'),userId:me.id,courseId:c.id,orderId:order.id,createdAt:now()});save();
    return json(res,200,{order,note:'تم الاشتراك في وضع الدفع التجريبي TEST — لم تُطلب أو تُحفظ أي بيانات بطاقة'})}
  if(p==='/api/progress'&&req.method==='POST'){const c=learnerCourse(b.courseId);if(!c)return;
    if(!allLessons(c).some(l=>l.id===b.lessonId))return json(res,404,{error:'الدرس غير موجود في هذا الكورس'});
    const k=me.id+':'+c.id;S.progress[k]=S.progress[k]||[];
    if(b.completed===false)S.progress[k]=S.progress[k].filter(x=>x!==b.lessonId);
    else if(!S.progress[k].includes(b.lessonId))S.progress[k].push(b.lessonId);
    save();return json(res,200,{progress:progressOf(me.id,c)})}
  if(p==='/api/quiz/submit'&&req.method==='POST'){const c=learnerCourse(b.courseId);if(!c)return;
    const quiz=allQuizzes(c).find(q=>q.id===b.quizId);if(!quiz)return json(res,404,{error:'الاختبار غير موجود'});
    const r=gradeQuiz(quiz,b.answers);const attempt={id:id('qa'),userId:me.id,courseId:c.id,quizId:quiz.id,...r,createdAt:now()};
    S.quizAttempts.push(attempt);save();return json(res,200,{attempt})}
  if(p==='/api/assignment/submit'&&req.method==='POST'){const c=learnerCourse(b.courseId);if(!c)return;
    const asg=c.sections.flatMap(s=>s.assignments).find(a=>a.id===b.assignmentId);if(!asg)return json(res,404,{error:'الواجب غير موجود'});
    if(!String(b.text||'').trim())return json(res,400,{error:'اكتب إجابتك أولًا'});
    const sub={id:id('sub'),userId:me.id,courseId:c.id,assignmentId:asg.id,text:b.text,createdAt:now()};S.submissions.push(sub);save();
    return json(res,200,{submission:sub,note:'تم التسليم — التقييم يدوي من المدرّب'})}
  if(p==='/api/certificate'&&req.method==='POST'){const c=learnerCourse(b.courseId);if(!c)return;
    const prog=progressOf(me.id,c);
    if(prog.totalLessons===0||prog.percent<100)return json(res,400,{error:`أكمل كل الدروس أولًا (تقدمك ${prog.percent}%)`,progress:prog});
    let cert=S.certificates.find(x=>x.userId===me.id&&x.courseId===c.id);
    if(!cert){cert={id:id('cert'),userId:me.id,courseId:c.id,code:'CP-'+crypto.randomBytes(6).toString('hex').toUpperCase(),issuedAt:now()};
      S.certificates.push(cert);save()}
    return json(res,200,{certificate:cert,verifyPath:'/api/verify?code='+cert.code})}
  if(p==='/api/assistant'&&req.method==='POST'){const c=learnerCourse(b.courseId);if(!c)return;
    return json(res,200,{result:assistantAnswer(c,b.question)})}
  if(p==='/api/analytics'){const a=S.academies.find(x=>x.id===url.searchParams.get('academyId'));
    if(!a||(!isStaff(a,me.id)&&me.role!=='superadmin'))return json(res,403,{error:'غير مصرح: تحليلات الأكاديمية لفريقها فقط'});
    return json(res,200,{analytics:analytics(a.id),submissions:S.submissions.filter(s=>S.courses.some(c=>c.id===s.courseId&&c.academyId===a.id)).length,
      quizAttempts:S.quizAttempts.filter(s=>S.courses.some(c=>c.id===s.courseId&&c.academyId===a.id)).length})}
  return json(res,404,{error:'غير موجود'});
  }catch(e){return json(res,500,{error:String(e.message||e)})}
}
module.exports=handler;module.exports._test={gradeQuiz,assistantAnswer,progressOf,analytics,publicCourse,SAMPLE,getState:()=>S};
