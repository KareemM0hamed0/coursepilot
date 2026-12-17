process.env.COURSEPILOT_DATA='/tmp/coursepilot-test-'+Date.now()+'.json';
const assert=require('assert');const app=require('./api/app');let n=0;const ok=(c,m)=>{assert(c,m);n++;console.log('✓',m)};
async function call(method,path,body,token){let status,data;const req={method,url:path,headers:token?{authorization:'Bearer '+token}:{},async*[Symbol.asyncIterator](){if(body)yield Buffer.from(JSON.stringify(body))}};
 const res={writeHead(s){status=s},end(d){try{data=JSON.parse(d)}catch(e){data=d}}};await app(req,res);return{status,data}}
(async()=>{
 let owner=await call('POST','/api/register',{name:'Owner',email:'o@test',password:'secret1',academy:'Academy A'});
 ok(owner.data.user.role==='superadmin','first user Super Admin');
 let student=await call('POST','/api/register',{name:'Student',email:'s@test',password:'secret1',academy:'Student HQ'});
 ok(student.data.user.role==='user','second user normal');
 let outsider=await call('POST','/api/register',{name:'Out',email:'x@test',password:'secret1',academy:'Academy B'});
 const A=owner.data.academy.id,OT=owner.data.token,ST=student.data.token,XT=outsider.data.token;
 // academy + course builder
 let c=await call('POST','/api/courses',{academyId:A,title:'CCNA Basics',price:500,currency:'EGP'},OT);
 ok(c.status===200&&c.data.course.published===false,'course created as draft');
 const cid=c.data.course.id;
 let sec=await call('POST','/api/courses/section',{courseId:cid,title:'Fundamentals'},OT);
 const sid=sec.data.section.id;ok(!!sid,'section added');
 let l1=await call('POST','/api/courses/lesson',{courseId:cid,sectionId:sid,title:'What is a network?',body:'A network connects devices to exchange data. Each device uses a unique IP address. A protocol is a set of rules for exchanging data.'},OT);
 let l2=await call('POST','/api/courses/lesson',{courseId:cid,sectionId:sid,title:'OSI model',body:'The OSI model has seven layers. The network layer handles routing and IP addresses.'},OT);
 ok(l1.status===200&&l2.status===200,'two lessons added');
 let quiz=await call('POST','/api/courses/quiz',{courseId:cid,sectionId:sid,title:'Quiz',questions:[
   {q:'Purpose of an IP address?',choices:['Identify device','Speed CPU'],answer:0},
   {q:'OSI layers?',choices:['Five','Seven'],answer:1}]},OT);
 const qid=quiz.data.quizId;ok(!!qid,'quiz added');
 ok(!JSON.stringify(quiz.data.course).includes('"answer"'),'quiz answers never sent to clients');
 let asg=await call('POST','/api/courses/assignment',{courseId:cid,sectionId:sid,title:'HW',prompt:'Summarize OSI'},OT);
 const aid=asg.data.assignment.id;ok(!!aid,'assignment added');
 // tenant isolation before publish/checkout
 let iso1=await call('POST','/api/courses/lesson',{courseId:cid,sectionId:sid,title:'Hack',body:'x'},XT);
 ok(iso1.status===403,'tenant isolation: other academy staff cannot edit course');
 let iso2=await call('GET','/api/analytics?academyId='+A,null,XT);
 ok(iso2.status===403,'tenant isolation: analytics denied cross-tenant');
 let iso3=await call('POST','/api/assistant',{courseId:cid,question:'IP address'},ST);
 ok(iso3.status===403,'non-enrolled student denied assistant/content');
 // coupon + publish + checkout idempotency (500 - 20% = 400 by hand)
 await call('POST','/api/coupons',{academyId:A,code:'CCNA20',percent:20},OT);
 await call('POST','/api/courses/update',{courseId:cid,published:true},OT);
 let bad=await call('POST','/api/checkout',{courseId:cid,couponCode:'NOPE'},ST);
 ok(bad.status===400,'invalid coupon rejected server-side');
 let buy=await call('POST','/api/checkout',{courseId:cid,couponCode:'ccna20',idempotencyKey:'k1'},ST);
 ok(buy.data.order.total===400&&buy.data.order.discount===100&&buy.data.order.mode==='test','coupon checkout 500->400 test mode');
 let again=await call('POST','/api/checkout',{courseId:cid,couponCode:'CCNA20',idempotencyKey:'k2'},ST);
 ok(again.data.alreadyEnrolled===true&&again.data.order.id===buy.data.order.id,'duplicate checkout idempotent, same order');
 // progress + quiz grading + assignment
 let p1=await call('POST','/api/progress',{courseId:cid,lessonId:l1.data.lesson.id,completed:true},ST);
 ok(p1.data.progress.percent===50,'progress 1/2 = 50%');
 let early=await call('POST','/api/certificate',{courseId:cid},ST);
 ok(early.status===400,'certificate denied before completion');
 let att=await call('POST','/api/quiz/submit',{courseId:cid,quizId:qid,answers:[0,0]},ST);
 ok(att.data.attempt.correct===1&&att.data.attempt.score===50,'quiz graded server-side 1/2 = 50%');
 let sub=await call('POST','/api/assignment/submit',{courseId:cid,assignmentId:aid,text:'Seven layers...'},ST);
 ok(sub.status===200,'assignment submitted');
 // assistant citation + honest not-found
 let ans=await call('POST','/api/assistant',{courseId:cid,question:'What does an IP address do?'},ST);
 ok(ans.data.result.found&&ans.data.result.citation.lessonTitle==='What is a network?','assistant answers with lesson citation');
 let miss=await call('POST','/api/assistant',{courseId:cid,question:'Explain quantum chromodynamics quarks'},ST);
 ok(!miss.data.result.found&&/لم أجد/.test(miss.data.result.answer),'assistant honest not-found');
 // complete -> certificate -> public verify
 await call('POST','/api/progress',{courseId:cid,lessonId:l2.data.lesson.id,completed:true},ST);
 let cert=await call('POST','/api/certificate',{courseId:cid},ST);
 ok(/^CP-/.test(cert.data.certificate.code),'certificate issued at 100%');
 let cert2=await call('POST','/api/certificate',{courseId:cid},ST);
 ok(cert2.data.certificate.code===cert.data.certificate.code,'certificate re-issue idempotent');
 let ver=await call('GET','/api/verify?code='+cert.data.certificate.code);
 ok(ver.data.valid&&ver.data.studentName==='Student'&&ver.data.courseTitle==='CCNA Basics','public verify-by-code (no auth)');
 let verBad=await call('GET','/api/verify?code=CP-XXXX');
 ok(verBad.status===404&&verBad.data.valid===false,'verify rejects unknown code');
 // analytics from actual orders
 let an=await call('GET','/api/analytics?academyId='+A,null,OT);
 ok(an.data.analytics.orders===1&&an.data.analytics.revenueTestMode===400&&an.data.analytics.enrollments===1,'analytics from actual orders/enrollments');
 // sample labelled + bootstrap catalog
 let smp=await call('POST','/api/courses/sample',{academyId:A},OT);
 ok(smp.data.course.sample===true&&/تجريبي/.test(smp.data.course.title),'labelled sample course');
 let boot=await call('GET','/api/bootstrap',null,ST);
 ok(boot.data.catalog.length===2&&boot.data.enrollments.length===1,'bootstrap catalog + enrollments');
 console.log('LOGIC OK',n,'checks');
})().catch(e=>{console.error(e);process.exit(1)});
