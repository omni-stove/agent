/**
 * Answers of 楽天トラベル's APIs shaped as the examples in Rakuten Web Service's documentation (format version 1),
 * trimmed to a few areas and hotels. Shared by the client's and `search_hotels`' tests.
 */

/** A GetAreaClass answer: 北海道 (札幌 with 詳細), 東京都 (23区 with 詳細, 府中), 広島県 (府中) and 沖縄県. */
export const AREA_CLASSES = {
	areaClasses: {
		largeClasses: [
			{
				largeClass: [
					{ largeClassCode: "japan", largeClassName: "日本" },
					{
						middleClasses: [
							{
								middleClass: [
									{ middleClassCode: "hokkaido", middleClassName: "北海道" },
									{
										smallClasses: [
											{
												smallClass: [
													{ smallClassCode: "sapporo", smallClassName: "札幌" },
													{
														detailClasses: [
															{
																detailClass: {
																	detailClassCode: "A",
																	detailClassName: "札幌駅・大通公園・すすきの",
																},
															},
															{
																detailClass: {
																	detailClassCode: "B",
																	detailClassName: "定山渓",
																},
															},
														],
													},
												],
											},
										],
									},
								],
							},
							{
								middleClass: [
									{ middleClassCode: "tokyo", middleClassName: "東京都" },
									{
										smallClasses: [
											{
												smallClass: [
													{
														smallClassCode: "tokyo",
														smallClassName: "東京23区内",
													},
													{
														detailClasses: [
															{
																detailClass: {
																	detailClassCode: "A",
																	detailClassName:
																		"東京駅・銀座・秋葉原・東陽町・葛西",
																},
															},
															{
																detailClass: {
																	detailClassCode: "F",
																	detailClassName: "新宿・中野・荻窪・四谷",
																},
															},
														],
													},
												],
											},
											{
												smallClass: [
													{
														smallClassCode: "fuchu",
														smallClassName: "府中・調布・町田",
													},
												],
											},
										],
									},
								],
							},
							{
								middleClass: [
									{ middleClassCode: "hiroshima", middleClassName: "広島県" },
									{
										smallClasses: [
											{
												smallClass: [
													{
														smallClassCode: "fuchu",
														smallClassName: "府中・三次・庄原",
													},
												],
											},
										],
									},
								],
							},
							{
								middleClass: [
									{ middleClassCode: "okinawa", middleClassName: "沖縄県" },
									{
										smallClasses: [
											{
												smallClass: [
													{ smallClassCode: "nahashi", smallClassName: "那覇" },
												],
											},
										],
									},
								],
							},
						],
					},
				],
			},
		],
	},
};

/** A VacantHotelSearch answer with two hotels: one with two plans, one without reviews. */
export const VACANT_HOTELS = {
	pagingInfo: { recordCount: 42, pageCount: 5, page: 1, first: 1, last: 10 },
	hotels: [
		{
			hotel: [
				{
					hotelBasicInfo: {
						hotelNo: 74944,
						hotelName: "ホテル西新宿",
						hotelInformationUrl:
							"https://img.travel.rakuten.co.jp/image/tr/api/hs/Ksc1K/?f_no=74944",
						planListUrl:
							"https://img.travel.rakuten.co.jp/image/tr/api/hs/Ksc1K/?f_no=74944&f_flg=PLAN",
						hotelKanaName: "ほてるにししんじゅく",
						hotelSpecial: "新宿駅から徒歩5分",
						hotelMinCharge: 9000,
						latitude: 35.6905,
						longitude: 139.6953,
						postalCode: "160-0023",
						address1: "東京都",
						address2: "新宿区西新宿1-1-1",
						telephoneNo: "03-0000-0000",
						access: "JR新宿駅西口より徒歩5分",
						nearestStation: "新宿",
						reviewCount: 1234,
						reviewAverage: 4.21,
					},
				},
				{
					roomInfo: [
						{
							roomBasicInfo: {
								roomClass: "dtw",
								roomName: "デラックスツイン",
								planId: 5123456,
								planName: "【朝食付き】ゆったりステイ",
								pointRate: 1,
								withDinnerFlag: 0,
								dinnerSelectFlag: 0,
								withBreakfastFlag: 1,
								breakfastSelectFlag: 0,
								payment: "0",
								reserveUrl:
									"https://img.travel.rakuten.co.jp/image/tr/api/re/pvonD/?f_no=74944&f_flg=PLAN&f_camp_id=5123456&f_syu=dtw",
								salesformFlag: 0,
							},
						},
						{
							dailyCharge: {
								stayDate: "2026-12-11",
								rakutenCharge: 15000,
								total: 30000,
								chargeFlag: 0,
							},
						},
					],
				},
				{
					roomInfo: [
						{
							roomBasicInfo: {
								roomClass: "stw",
								roomName: "スタンダードツイン",
								planId: 5123457,
								planName: "【素泊まり】シンプルステイ",
								withDinnerFlag: 0,
								withBreakfastFlag: 0,
								reserveUrl:
									"https://img.travel.rakuten.co.jp/image/tr/api/re/pvonD/?f_no=74944&f_flg=PLAN&f_camp_id=5123457&f_syu=stw",
							},
						},
						{
							dailyCharge: {
								stayDate: "2026-12-11",
								rakutenCharge: 11000,
								total: 22000,
								chargeFlag: 0,
							},
						},
					],
				},
			],
		},
		{
			hotel: [
				{
					hotelBasicInfo: {
						hotelNo: "180001",
						hotelName: "新宿ゲストハウス",
						address1: "東京都",
						address2: "新宿区百人町2-2-2",
						access: "",
						nearestStation: "新大久保",
						reviewCount: 0,
						reviewAverage: 0,
					},
				},
				{
					roomInfo: [
						{
							roomBasicInfo: {
								roomName: "和室",
								planId: 77,
								planName: "2食付きプラン",
								withDinnerFlag: 1,
								withBreakfastFlag: 1,
								reserveUrl:
									"https://img.travel.rakuten.co.jp/image/tr/api/re/pvonD/?f_no=180001&f_flg=PLAN&f_camp_id=77",
							},
						},
						{ dailyCharge: { stayDate: "2026-12-11", total: 26000 } },
					],
				},
			],
		},
	],
};

/** A fake `fetch` that answers per API, recording every URL it was sent. */
export function fakeRakuten(answers: {
	areas?: () => Response;
	vacant?: () => Response;
}) {
	const urls: URL[] = [];
	const headers: Headers[] = [];
	const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		urls.push(url);
		headers.push(new Headers(init?.headers));
		if (url.pathname.includes("/GetAreaClass/")) {
			return (answers.areas ?? (() => Response.json(AREA_CLASSES)))();
		}
		if (url.pathname.includes("/VacantHotelSearch/")) {
			return (answers.vacant ?? (() => Response.json(VACANT_HOTELS)))();
		}
		return new Response("not found", { status: 404 });
	}) as typeof fetch;
	return {
		fetch: fetcher,
		urls,
		headers,
		calls: (api: "GetAreaClass" | "VacantHotelSearch") =>
			urls.filter((url) => url.pathname.includes(`/${api}/`)),
	};
}

/** Rakuten's error body. */
export function rakutenError(
	status: number,
	error: string,
	description: string,
): Response {
	return Response.json({ error, error_description: description }, { status });
}
