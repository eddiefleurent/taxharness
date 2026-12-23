const njBoxes = (spec: string): readonly string[] => spec.split("|");

export const NJ_1040_DIGIT_BOXES = {
  grossIncome: njBoxes("270|29|204|undefined_87|205|206|undefined_88|207|208|undefined_89|209"),
  taxableIncome: njBoxes("Enter Code4332|40|undefined_114_line40|Text19|Text20|Text30|Text37|Text38|Text39|Text40|Text41"),
  tax: njBoxes("Enter Code4332243ew|4036y54ethdf|42|undefined_119|undefined_120|Text43|Text44|Text45|Text46|Text63"),
  otherStateCredit: njBoxes(
    "Enter Code4332243ew56u6yt|4036y54ethdf56tykhj6z3|43|undefined_121|undefined_122|Text64|Text74|Text84|Text94|Text95",
  ),
  balanceOfTax: njBoxes(
    "Enter Code4332243ewR@434|4036y54ethdf!!!##$$|45|undefined_125|undefined_126|Text99|Text102|Text108|Text109|Text110",
  ),
  totalTax: njBoxes("Enter Code4332243ew^^%$#|4036y54ethdf%%^87|53|undefined_141|undefined_142|Text148|Text149|Text150|Text151|Text152"),
  withholding: njBoxes(
    "undefined_1471qerw|undefined_114_line55|undefined_143|undefined_144|undefined_145|Text153|Text154|Text155|Text156|Text157",
  ),
  estimatedPayments: njBoxes("56!#$$|56|undefined_147|undefined_148|undefined_149|Text160|55|undefined_146|Text158|Text159"),
  ptetCredit: njBoxes("63#4ytg|63|undefined_163|undefined_164|undefined_165|Text187|Text188|Text189|Text190|Text191"),
  totalPayments: njBoxes("undefined_167|66page2!!|62|undefined_160|undefined_161|66|undefined_172|Text202|Text203|Text204"),
  taxDue: njBoxes(
    "67AA12vvff434tei7yt#|67AA12vvff434te|67AA12133vvve367AA12vvff434te|67AA127434ERDFvfr67AA12vvff434te|67AA12697TDFGCXDqaffw67AA12vvff434te|672wqreafd67AA12vvff434te|undefined_173t24wsd67AA12vvff434te|Text20523rwefa67AA12vvff434te|Text2061ddwQz1267AA12vvff434te|Text20711231167AA12vvff434te",
  ),
  overpayment: njBoxes(
    "74112###5z5643|7412###5z564312###5z5643|undefined_18112###5z564312###5z5643|undefined_18212###5z564312###5z5643|undefined_18312###5z564312###5z5643|Text22912###5z564312###5z5643|Text23012###5z564312###5z5643|Text23112###5z564312###5z5643|Text23212###5z564312###5z5643|Text23312###5z564312###5z5643",
  ),
  balanceDue: njBoxes("754112###|75|undefined_184|undefined_185|undefined_186|Text234|Text235|Text236|Text237|Text238"),
  refund: njBoxes("764112###|76|undefined_187|undefined_188|undefined_189|Text240|Text241|Text242|Text243|Text244"),
  residencyFrom: njBoxes("Text21|Text22|Text23|Text24"),
  residencyTo: njBoxes("Text25|Text26|Text27|Text28"),
} as const;
