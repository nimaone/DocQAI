import os
os.environ["USE_TF"] = "0"

import laya

MODEL_DIR = r"J:\project\DocQAI\models\laya-multilingual"
agent = laya.load(MODEL_DIR)

questions = {
    "severity": {
        "type": "choice",
        "instructions": "شدت علائم را طبق توضیحات بالا تعیین کنید.",
        "criteria": {
            "emergency": "علائم فوری/خطرناک و نیاز به اورژانس",
            "urgent": "نیاز به ویزیت پزشک طی ۲۴ ساعت",
            "routine": "پیگیری عادی، مراقبت خانگی یا مشاوره غیرفوری",
        },
    },
    "needs_doctor": {
        "type": "noul",
        "instructions": "آیا بیمار به معاینه یا درمان پزشکی فوری نیاز دارد؟",
    },
    "recommended_path": {
        "type": "choice",
        "instructions": "بهترین پیشنهاد اولیه برای مراقبت را انتخاب کنید.",
        "criteria": {
            "call_115": "تماس با ۱۱۵/اورژانس",
            "pharmacy_otc": "ریستش با مشاوره داروساز معتبر بدن",
            "self_care": "مراقبت خانگی و استراحت",
        },
    },
}

states = [
    "پنجاه ساله، سرگیجه و حالت تهوع به همراه درد قفسه سینه شدید، آسپرین ۸۰ مصرف کرده است.",
    "کودک ۵ ساله، تب بالا بالای ۳۹ درجه، بی‌اشتهایی، دو روز ادامه داشته است.",
    "سردرد خفیف پس از کار، شب بهبود می‌یابد، سابقه میگرن ندارد.",
]

for i, state in enumerate(states, 1):
    result = agent.predict({"body": state}, questions)
    answers = result["answers"]
    print(f"--- Case {i} ---")
    print("severity:", answers["severity"]["choice"], answers["severity"]["probabilities"])
    print("needs_doctor:", round(answers["needs_doctor"]["noul"], 4))
    print("recommended_path:", answers["recommended_path"]["choice"], answers["recommended_path"]["probabilities"])
    print("model:", result["model"])
    print()
