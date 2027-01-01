export function scheduleOneAVehicleSteps(taxYear: number, vehicleVin: string | undefined): Array<{ code: string; message: string }> {
  if (taxYear < 2026) {
    if (vehicleVin) return [];
    return [
      {
        code: "SCHEDULE_1A_VEHICLE_VIN",
        message:
          "Schedule 1-A, line 22: enter the vehicle identification number for each qualifying vehicle loan, splitting the interest between lines 22a and 22b if there are two vehicles.",
      },
    ];
  }
  if (vehicleVin) {
    return [
      {
        code: "SCHEDULE_1A_VEHICLE_QUESTIONS_2026",
        message: "Schedule 1-A, line 28a: answer the original-use and final-assembly questions for the qualifying vehicle.",
      },
    ];
  }
  return [
    {
      code: "SCHEDULE_1A_VEHICLE_VIN_2026",
      message:
        "Schedule 1-A, lines 28a–28b: enter each qualifying vehicle's VIN and answer the original-use and final-assembly questions, splitting interest between lines 28a and 28b if there are two vehicles.",
    },
  ];
}
