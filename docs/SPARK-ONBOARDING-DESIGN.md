# تصميم التسجيل والصلاحيات على Firebase Spark — RAM CLINICS

هذا الفرع (`review/spark-security-and-ux`) للمراجعة فقط. لم يتم تعديل الإنتاج أو دمج التغييرات أو نشر قواعد Firestore على المشروع الفعلي.

## الملخص المعماري

للاستغناء عن الموافقات اليدوية المتكررة بالبريد الإلكتروني مع الحفاظ على **Firebase Spark** (بدون فرض ترقية Blaze) ودون فتح ملفات المرضى أو إضعاف صلاحيات الموظفين، تم اعتماد مسار **رموز الدعوة أحادية الاستخدام والمُشفّرة (Hashed Single-Use Invite Codes)**:

1. **تسجيل المرضى وربط الملف (`patient.html`)**:
   - يُنشئ المدير/المسؤول رمز ربط مؤقت (افتراضيًا 7 أيام، بحد أقصى 30 يومًا) عبر `createPatientInviteCode` مرتبطًا بـ `patientId` موجود في `ram_care_patient_contacts`، ويمكن ربطه ببريد إلكتروني محدد.
   - يُخزَّن الرمز في `ram_care_onboarding_codes/{sha256}` فقط (مُشفّر بـ SHA-256، ولا يُحفظ النص الأصلي أبدًا).
   - يقوم المريض بإنشاء حساب، وتأكيد البريد الإلكتروني، ثم إدخال الرمز في `patient.html` لتفعيل الربط فورًا عبر `redeemPatientInviteCode` بعملية `fsCommit` ذرية (`used: true` + إنشاء ملف المستخدم).

2. **تسجيل الموظفين وتفعيل الصلاحية (`staff-request.html`)**:
   - يُنشئ المدير رمز دعوة أحادي الاستخدام عبر `createStaffInviteCode` مرتبطًا بدور مسموح به فقط (`reception`, `doctor`, `nursing`, `intern`, `session_doctor`)، مع خيار ربطه ببريد إلكتروني معين.
   - لا توجد أي قائمة لاختيار الدور داخل صفحة الموظف؛ الدور يُقرأ حصريًا من سجل الخادم بعد التحقق من الرمز وصلاحيته وتأكيد البريد الإلكتروني عبر `redeemStaffInviteCode`.
   - لدور `session_doctor`، يظل فحص الجاهزية (`sessionDoctorAccessV1`) شرطًا إلزاميًا قبل الإنشاء والتفعيل.

3. **إغلاق الثغرات في قواعد Firestore**:
   - إغلاق `ram_care_onboarding_codes` و`ram_care_public_booking_limits` بالكامل أمام العملاء (`allow read, write: if false;`).
   - فرض التحقق من المخطط `safePatientAdminViewRecord` على كتابات المدير داخل `ram_care_patient_admin`.
   - عزل `ram_care_patient_finance` بشكل صريح للمدير فقط.
   - استبعاد جميع المجموعات المخصصة (`ram_care_patient_admin`, `ram_care_patient_finance`, `ram_care_public_booking_limits`, `ram_care_onboarding_codes`) من قاعدة الـ fallback العامة للمدير.

4. **الصياغات المحايدة**:
   - تم توحيد رسائل الواجهة والخادم بصياغات عربية محايدة (مثل: «يرجى تسجيل الدخول مرة أخرى»، «تم حفظ البيانات بنجاح»، «يمكن المحاولة مرة أخرى») دون مخاطبة المستخدم بصيغة مؤنثة أو مذكرة غير ضرورية، مع الحفاظ على قواميس الترجمة العربية/الإنجليزية متزامنة.

## حدود خدمات Firebase Spark و Cloudflare Pages

| الخدمة | الخطة | الاستخدام في هذا التصميم |
| --- | --- | --- |
| Firebase Authentication | Spark (مجاني) | تسجيل الدخول بالبريد وكلمة المرور وتأكيد البريد الإلكتروني بدون Cloud Functions |
| Cloud Firestore | Spark (50K قراءة / 20K كتابة / 20K حذف يوميًا، 1 GiB) | استخدام رمز الدعوة يستهلك قراءتين وكتابة ذرية واحدة فقط لكل تسجيل جديد |
| Cloudflare Pages + Workers | الخطة المجانية (100K طلب/يوم) | معالجة `/api/ram-clinics/callable/*` والتحقق من الهوية والرموز دون الحاجة إلى Firebase Blaze |

## خطوات ما قبل الدمج والنشر

- مراجعة الاختبارات الآلية في `tests/onboarding-and-neutral-language.test.mjs` وبقية حزمة الاختبارات.
- اختبار القواعد باستخدام Firestore Emulator على مشروع اختبار منفصل.
- ✅ تمت إضافة واجهة إصدار رموز الدعوة (للمريض والموظف) داخل لوحة المدير في `public/index.html` (`patientInviteCodePanel` و`staffInviteCodePanel`) باستخدام `textContent` فقط لمنع أي XSS.
- عدم النشر على الإنتاج إلا بعد موافقة صريحة.
