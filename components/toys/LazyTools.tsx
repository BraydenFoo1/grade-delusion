"use client";

import dynamic from "next/dynamic";

// Each of these gets its own script file, so pages that only preload the home page (such as sign-in) do not
// download them. They are still rendered on the server.
export const ParodyQuiz = dynamic(() => import("../ParodyQuiz"));
export const CertificateGenerator = dynamic(() => import("./CertificateGenerator"));
export const DustOMeter = dynamic(() => import("./DustOMeter"));
export const ExamEightBall = dynamic(() => import("./ExamEightBall"));
