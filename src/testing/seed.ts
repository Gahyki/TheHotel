import { buildPolicySnapshot } from '../cancellation/policy.ts';
import type { Clock } from '../core/clock.ts';
import { HotelError } from '../core/errors.ts';
import { DEFAULT_SETTINGS } from '../core/settings.ts';
import type {
  CancellationRule,
  FeeKind,
  IsoDate,
  LocalizedText,
  Occupancy,
  Stay,
} from '../core/types.ts';
import {
  addDays,
  compareIsoDates,
  hotelLocalToInstant,
  nextLeapDay,
  todayInHotelZone,
} from '../dates/calendar.ts';
import type { HotelDb } from '../db/client.ts';
import { renderPolicyText } from '../i18n/policy-text.ts';
import type { PaymentMethod } from '../payments/port.ts';
import { quoteRatePlan } from '../pricing/load.ts';
import { type BookingFixtureInput, insertBookingFixture } from './bookings.ts';
import {
  type AmenityFixture,
  insertAmenities,
  insertPropertyContent,
  type NearbyPlaceFixture,
  type PhotoFixture,
  type PropertyContentFixture,
  type RateDayFixture,
  type ReviewFixture,
} from './content.ts';
import {
  buildPropertyFixture,
  type InventoryRange,
  insertInventory,
  insertPropertyFixture,
  type PlaceFixture,
  type PropertyFixture,
  type RoomTypeOverride,
  type TierOption,
} from './fixtures.ts';
import { fixtureId } from './ids.ts';

export interface DemoSeedOptions {
  clock: Clock;
  /** The horizon the site runs with (settings.bookingHorizonDays); 540 by default. */
  bookingHorizonDays?: number;
}

/** A confirmed booking the seed writes with insertBookingFixture, priced when it is written. */
export interface DemoBooking extends Omit<BookingFixtureInput, 'quote' | 'policy' | 'occupancy'> {
  occupancy: Occupancy;
  paymentMethod: PaymentMethod;
}

export interface DemoSeed {
  /** Today in Asia/Tokyo by the clock; every seeded date is relative to it. */
  today: IsoDate;
  /**
   * nextLeapDay(today) when it is inside the horizon (2028-02-29 from 2026-12-29 under the defaults),
   * with stays across it seeded; null when the next 29 February is further away than the horizon.
   */
  leapDay: IsoDate | null;
  properties: PropertyFixture[];
  amenities: AmenityFixture[];
  content: PropertyContentFixture[];
  /** Every room type from today (same-day rooms) to past the horizon; one room type has stop-sell nights. */
  inventory: InventoryRange[];
  bookings: DemoBooking[];
  /** Room types whose every room is booked for the stay; one property is sold out entirely. */
  fullyBooked: Array<{ propertyId: string; roomTypeId: string; stay: Stay }>;
  /** A stay across leapDay with rooms left (one room of its kind is booked); null with leapDay. */
  leapStay: Stay | null;
}

const t = (en: string, ja: string, zhCN: string, zhTW: string, ko: string): LocalizedText => ({
  en,
  ja,
  zhCN,
  zhTW,
  ko,
});

const OKINAWA: PlaceFixture = {
  code: 'okinawa',
  name: t('Okinawa Main Island', '沖縄本島', '冲绳本岛', '沖繩本島', '오키나와 본섬'),
  sortOrder: 0,
};
const MIYAKO: PlaceFixture = {
  code: 'miyako',
  name: t('Miyako Islands', '宮古諸島', '宫古群岛', '宮古群島', '미야코 제도'),
  sortOrder: 1,
};

const AMENITIES: AmenityFixture[] = [
  ['kitchen', 'kitchen', t('Full kitchen', 'フルキッチン', '全套厨房', '完整廚房', '풀 키친')],
  [
    'washer_dryer',
    'washer',
    t('Washer and dryer', '洗濯乾燥機', '洗衣机和烘干机', '洗衣機與烘乾機', '세탁기 및 건조기'),
  ],
  ['balcony', 'balcony', t('Large balcony', '広いバルコニー', '大阳台', '大陽台', '넓은 발코니')],
  ['free_parking', 'parking', t('Free parking', '無料駐車場', '免费停车', '免費停車', '무료 주차')],
  ['wifi', 'wifi', t('Free Wi-Fi', '無料Wi-Fi', '免费 Wi-Fi', '免費 Wi-Fi', '무료 와이파이')],
  ['ocean_view', 'ocean', t('Ocean view', 'オーシャンビュー', '海景', '海景', '오션뷰')],
  ['bathtub', 'bath', t('Bathtub', 'バスタブ', '浴缸', '浴缸', '욕조')],
  [
    'baby_cot',
    'crib',
    t(
      'Baby cot on request',
      'ベビーベッド（要予約）',
      '婴儿床（需预约）',
      '嬰兒床（需預約）',
      '아기 침대 (요청 시)',
    ),
  ],
].map(([code, icon, name], index) => ({
  id: fixtureId('amenity', index + 1),
  code: code as string,
  icon: icon as string,
  name: name as LocalizedText,
  sortOrder: index,
}));

// Each property names its own top tier.
const DOUBLE_KING = t('Double King', 'ダブルキング', '双王床', '雙王床', '더블 킹');
const GRAND_LOFT = t('Grand Loft', 'グランドロフト', '大阁楼', '大閣樓', '그랜드 로프트');
const REEF_VILLA = t('Reef Villa', 'リーフヴィラ', '珊瑚礁别墅', '珊瑚礁別墅', '리프 빌라');
const FLEXIBLE = t('Flexible', 'フレキシブル', '灵活取消', '彈性取消', '유연한 요금');
const NON_REFUNDABLE = t('Non-refundable', '返金不可', '不可退款', '不可退款', '환불 불가');
const CLEANING = t('Cleaning fee', '清掃料', '清洁费', '清潔費', '청소비');
const SUPERMARKET = t('Supermarket', 'スーパーマーケット', '超市', '超市', '슈퍼마켓');
const NAHA_AIRPORT = t('Naha Airport', '那覇空港', '那霸机场', '那霸機場', '나하 공항');

interface RoomPlan extends RoomTypeOverride {
  name: LocalizedText;
  description: LocalizedText;
  /** Rooms of this type per night. */
  total: number;
  amenityCodes: string[];
  photo: { file: string; alt: LocalizedText };
}

interface ReviewPlan {
  locale: ReviewFixture['locale'];
  rating: number;
  title: string;
  body: string;
  author: string;
  country: string;
  translations?: LocalizedText;
}

interface PropertyPlan {
  n: number;
  slug: string;
  region: PlaceFixture;
  area: PlaceFixture;
  property: NonNullable<Parameters<typeof buildPropertyFixture>[0]>['property'];
  /** The property's own ladder, top first. */
  tiers: TierOption[];
  /** By tier code. */
  rooms: Record<string, RoomPlan>;
  policy: { code: string; name: LocalizedText; rules: CancellationRule[] };
  fees: Array<{
    code: string;
    name: LocalizedText;
    kind: FeeKind;
    amountYen: number;
    taxable: boolean;
  }>;
  amenityCodes: string[];
  photos: Array<{ file: string; alt: LocalizedText }>;
  nearby: Array<Omit<NearbyPlaceFixture, 'id' | 'sortOrder'>>;
  reviews: ReviewPlan[];
}

const PLANS: PropertyPlan[] = [
  {
    n: 1,
    slug: 'chatan-shore-residences',
    region: OKINAWA,
    area: { code: 'chatan', name: t('Chatan', '北谷町', '北谷町', '北谷町', '차탄'), sortOrder: 0 },
    property: {
      name: t(
        'Chatan Shore Residences',
        '北谷ショアレジデンス',
        '北谷海岸公寓',
        '北谷海岸公寓',
        '차탄 쇼어 레지던스',
      ),
      tagline: t(
        'Spacious apartments minutes from the sea',
        '海まですぐの広々アパートメント',
        '离海边只有几分钟的宽敞公寓',
        '離海邊只有幾分鐘的寬敞公寓',
        '바다까지 몇 분 거리의 넓은 아파트',
      ),
      description: t(
        'Apartments with full kitchens and wide balconies on the Chatan shore, made for families and friends who want to live like locals for a while.',
        '北谷の海辺に建つ、フルキッチンと広いバルコニーを備えたアパートメント。家族や友人と、暮らすように滞在できます。',
        '位于北谷海边的公寓，配有全套厨房和宽敞阳台，适合家人和朋友像当地人一样住上一段时间。',
        '位於北谷海邊的公寓，配有完整廚房和寬敞陽台，適合家人和朋友像當地人一樣住上一段時間。',
        '차탄 해변에 자리한 풀 키친과 넓은 발코니를 갖춘 아파트로, 가족과 친구가 현지인처럼 머물기 좋습니다.',
      ),
      // Real districts with block number 0, which no real address has.
      postalCode: '904-0115',
      prefecture: '沖縄県',
      municipality: '中頭郡北谷町',
      streetAddress: '美浜0-4-7',
      building: 'ショアレジデンス北谷',
      romanizedAddress: '0-4-7 Mihama, Chatan, Nakagami District, Okinawa 904-0115',
      latitude: 26.3155,
      longitude: 127.756,
      checkInTime: '15:00',
      checkOutTime: '11:00',
    },
    tiers: [
      { code: 'double_king', kind: 'suite', name: DOUBLE_KING },
      {
        code: 'family_suite',
        kind: 'suite',
        name: t('Family Suite', 'ファミリースイート', '家庭套房', '家庭套房', '패밀리 스위트'),
      },
      {
        code: 'deluxe_double',
        kind: 'deluxe',
        name: t('Deluxe Double', 'デラックスダブル', '豪华双人房', '豪華雙人房', '디럭스 더블'),
      },
      {
        code: 'standard_twin',
        kind: 'standard',
        name: t('Standard Twin', 'スタンダードツイン', '标准双床房', '標準雙床房', '스탠다드 트윈'),
      },
    ],
    rooms: {
      double_king: {
        name: t(
          'Double King Ocean Apartment',
          'ダブルキング オーシャンアパートメント',
          '双王床海景公寓',
          '雙王床海景公寓',
          '더블 킹 오션 아파트',
        ),
        description: t(
          'Two king-size beds, a sofa bed, a full kitchen and a balcony facing the sunset.',
          'キングサイズベッド2台とソファベッド、フルキッチン、夕日を望むバルコニー付き。',
          '两张特大床和一张沙发床，配有全套厨房和面向日落的阳台。',
          '兩張特大床和一張沙發床，配有完整廚房和面向夕陽的陽台。',
          '킹사이즈 침대 2개와 소파베드, 풀 키친, 석양이 보이는 발코니.',
        ),
        kingBeds: 2,
        sofaBeds: 1,
        singleBeds: 0,
        maxGuests: 5,
        sizeSqm: 85,
        nightlyRateYen: 42_000,
        total: 2,
        amenityCodes: ['kitchen', 'washer_dryer', 'balcony', 'ocean_view', 'bathtub'],
        photo: {
          file: 'double-king.jpg',
          alt: t(
            'Two king beds by a window onto the sea',
            '海に面した窓辺のキングベッド2台',
            '临海窗边的两张特大床',
            '臨海窗邊的兩張特大床',
            '바다가 보이는 창가의 킹 침대 2개',
          ),
        },
      },
      family_suite: {
        name: t('Family Suite', 'ファミリースイート', '家庭套房', '家庭套房', '패밀리 스위트'),
        description: t(
          'A queen bed, two singles and a sofa bed around a large living room.',
          '広いリビングにクイーンベッド1台、シングルベッド2台、ソファベッド。',
          '宽敞客厅，配一张大床、两张单人床和一张沙发床。',
          '寬敞客廳，配一張大床、兩張單人床和一張沙發床。',
          '넓은 거실에 퀸 침대 1개, 싱글 침대 2개, 소파베드.',
        ),
        queenBeds: 1,
        singleBeds: 2,
        sofaBeds: 1,
        maxGuests: 6,
        sizeSqm: 72,
        nightlyRateYen: 36_000,
        total: 2,
        amenityCodes: ['kitchen', 'washer_dryer', 'balcony'],
        photo: {
          file: 'family-suite.jpg',
          alt: t(
            'Living room with a dining table for six',
            '6人掛けダイニングのあるリビング',
            '带六人餐桌的客厅',
            '附六人餐桌的客廳',
            '6인용 식탁이 있는 거실',
          ),
        },
      },
      deluxe_double: {
        name: t('Deluxe Double', 'デラックスダブル', '豪华双人房', '豪華雙人房', '디럭스 더블'),
        description: t(
          'A double bed, a sofa bed and a kitchenette with a view of the harbour.',
          'ダブルベッドとソファベッド、港を望むミニキッチン付き。',
          '一张双人床和一张沙发床，配有可看港口的小厨房。',
          '一張雙人床和一張沙發床，配有可看港口的小廚房。',
          '더블 침대와 소파베드, 항구가 보이는 간이 주방.',
        ),
        doubleBeds: 1,
        singleBeds: 0,
        sofaBeds: 1,
        maxGuests: 3,
        sizeSqm: 48,
        nightlyRateYen: 26_000,
        total: 4,
        amenityCodes: ['kitchen', 'balcony'],
        photo: {
          file: 'deluxe-double.jpg',
          alt: t(
            'Double bed in a bright room',
            '明るい部屋のダブルベッド',
            '明亮房间里的双人床',
            '明亮房間裡的雙人床',
            '밝은 방의 더블 침대',
          ),
        },
      },
      standard_twin: {
        name: t('Standard Twin', 'スタンダードツイン', '标准双床房', '標準雙床房', '스탠다드 트윈'),
        description: t(
          'Two single beds, a work desk and a compact kitchen.',
          'シングルベッド2台、デスク、コンパクトキッチン付き。',
          '两张单人床、书桌和小厨房。',
          '兩張單人床、書桌和小廚房。',
          '싱글 침대 2개, 책상, 소형 주방.',
        ),
        maxGuests: 2,
        sizeSqm: 36,
        nightlyRateYen: 19_000,
        total: 5,
        amenityCodes: ['kitchen'],
        photo: {
          file: 'standard-twin.jpg',
          alt: t(
            'Two single beds with fresh linen',
            '清潔なリネンのシングルベッド2台',
            '铺着干净床单的两张单人床',
            '鋪著乾淨床單的兩張單人床',
            '깨끗한 침구의 싱글 침대 2개',
          ),
        },
      },
    },
    policy: {
      code: 'flex48',
      name: t(
        'Free cancellation until 48 hours before check-in',
        'チェックイン48時間前までキャンセル無料',
        '入住前48小时可免费取消',
        '入住前48小時可免費取消',
        '체크인 48시간 전까지 무료 취소',
      ),
      rules: [
        { hoursBeforeCheckIn: 48, chargeBasisPoints: 0 },
        { hoursBeforeCheckIn: 24, chargeBasisPoints: 5000 },
      ],
    },
    fees: [{ code: 'cleaning', name: CLEANING, kind: 'per_stay', amountYen: 5_500, taxable: true }],
    amenityCodes: [
      'kitchen',
      'washer_dryer',
      'balcony',
      'free_parking',
      'wifi',
      'ocean_view',
      'baby_cot',
    ],
    photos: [
      {
        file: 'cover.jpg',
        alt: t(
          'Balcony at dusk above the Chatan shore',
          '夕暮れの北谷の海辺を望むバルコニー',
          '黄昏时俯瞰北谷海岸的阳台',
          '黃昏時俯瞰北谷海岸的陽台',
          '해 질 녘 차탄 해변이 내려다보이는 발코니',
        ),
      },
      {
        file: 'living-room.jpg',
        alt: t(
          'Light wood living room with a long sofa',
          '長いソファのある木目調のリビング',
          '带长沙发的浅木色客厅',
          '附長沙發的淺木色客廳',
          '긴 소파가 있는 밝은 원목 거실',
        ),
      },
      {
        file: 'kitchen.jpg',
        alt: t(
          'Family cooking together in the kitchen',
          'キッチンで一緒に料理する家族',
          '一家人在厨房一起做饭',
          '一家人在廚房一起做飯',
          '주방에서 함께 요리하는 가족',
        ),
      },
    ],
    nearby: [
      {
        code: 'supermarket',
        kind: 'supermarket',
        name: SUPERMARKET,
        latitude: 26.315,
        longitude: 127.759,
        minutes: 4,
        mode: 'on_foot',
      },
      {
        code: 'araha_beach',
        kind: 'beach',
        name: t('Araha Beach', 'アラハビーチ', '阿拉哈海滩', '阿拉哈海灘', '아라하 비치'),
        latitude: 26.3045,
        longitude: 127.7575,
        minutes: 9,
        mode: 'on_foot',
      },
      {
        code: 'american_village',
        kind: 'shopping',
        name: t(
          'American Village',
          '美浜アメリカンビレッジ',
          '美国村',
          '美國村',
          '아메리칸 빌리지',
        ),
        latitude: 26.316,
        longitude: 127.757,
        minutes: 5,
        mode: 'drive',
      },
      {
        code: 'naha_airport',
        kind: 'airport',
        name: NAHA_AIRPORT,
        latitude: 26.206,
        longitude: 127.646,
        minutes: 40,
        mode: 'drive',
      },
    ],
    reviews: [
      {
        locale: 'zh-TW',
        rating: 10,
        title: '空間超大，廚房很好用',
        body: '一家五口住得很舒服，廚房設備齊全，晚上散步到海邊看夕陽，非常推薦。',
        author: '美玲',
        country: 'TW',
        translations: t(
          'Plenty of room for the five of us and a well-equipped kitchen. We strolled to the beach for the sunset every evening.',
          '家族5人でも広々。キッチンの設備も充実していて、夕方は海辺まで散歩して夕日を眺めました。',
          '一家五口住得很舒服，厨房设备齐全，晚上散步到海边看夕阳，非常推荐。',
          '一家五口住得很舒服，廚房設備齊全，晚上散步到海邊看夕陽，非常推薦。',
          '다섯 식구가 지내기에 충분히 넓고 주방 설비도 잘 갖춰져 있었어요. 저녁마다 해변까지 산책하며 노을을 봤어요.',
        ),
      },
      {
        locale: 'ko',
        rating: 10,
        title: '가족 여행에 딱이에요',
        body: '방이 넓고 세탁기와 건조기가 있어서 아이들과 함께 지내기 편했어요. 해변까지 금방이에요.',
        author: '지수',
        country: 'KR',
      },
      {
        locale: 'zh-CN',
        rating: 9,
        title: '位置方便，房间干净',
        body: '附近有超市，买菜做饭很方便。阳台很大，傍晚的风很舒服。',
        author: '晓雯',
        country: 'CN',
      },
      {
        locale: 'ja',
        rating: 9,
        title: '暮らすように過ごせました',
        body: 'キッチンが使いやすく、連泊でも快適でした。駐車場が無料なのも助かります。',
        author: 'ゆき',
        country: 'JP',
      },
      {
        locale: 'en',
        rating: 8,
        title: 'Great base for a family trip',
        body: 'Plenty of room for four adults, a proper kitchen and a quiet balcony. The beach and shops are close.',
        author: 'Daniel',
        country: 'AU',
      },
    ],
  },
  {
    n: 2,
    slug: 'naha-lantern-lofts',
    region: OKINAWA,
    area: { code: 'naha', name: t('Naha', '那覇市', '那霸市', '那霸市', '나하'), sortOrder: 1 },
    property: {
      name: t(
        'Naha Lantern Lofts',
        '那覇ランタンロフト',
        '那霸灯笼阁楼',
        '那霸燈籠閣樓',
        '나하 랜턴 로프트',
      ),
      tagline: t(
        'City lofts between Kokusai Street and the pottery lanes',
        '国際通りとやちむん通りの間の街なかロフト',
        '位于国际通与陶器街之间的城市阁楼',
        '位於國際通與陶器街之間的城市閣樓',
        '국제거리와 도자기 골목 사이의 도심 로프트',
      ),
      description: t(
        'High-ceilinged lofts in old Naha, close to markets, cafes and the airport monorail.',
        '市場やカフェ、空港へのモノレールに近い、那覇の旧市街にある天井の高いロフト。',
        '位于那霸老城区的挑高阁楼，靠近市场、咖啡馆和通往机场的单轨电车。',
        '位於那霸老城區的挑高閣樓，靠近市場、咖啡館和通往機場的單軌電車。',
        '시장과 카페, 공항 모노레일과 가까운 나하 구시가지의 층고 높은 로프트.',
      ),
      postalCode: '902-0065',
      prefecture: '沖縄県',
      municipality: '那覇市',
      streetAddress: '壺屋0-9-12',
      building: null,
      romanizedAddress: '0-9-12 Tsuboya, Naha, Okinawa 902-0065',
      latitude: 26.214,
      longitude: 127.689,
      checkInTime: '16:00',
      checkOutTime: '10:00',
    },
    tiers: [
      { code: 'grand_loft', kind: 'deluxe', name: GRAND_LOFT },
      {
        code: 'superior_queen',
        kind: 'superior',
        name: t('Superior Queen', 'スーペリアクイーン', '高级大床房', '高級大床房', '슈피리어 퀸'),
      },
      {
        code: 'standard_twin',
        kind: 'standard',
        name: t('Standard Twin', 'スタンダードツイン', '标准双床房', '標準雙床房', '스탠다드 트윈'),
      },
    ],
    rooms: {
      grand_loft: {
        name: t(
          'Grand Loft with Mezzanine',
          '中二階付きグランドロフト',
          '带夹层的大阁楼',
          '附夾層的大閣樓',
          '복층 그랜드 로프트',
        ),
        description: t(
          'Two king-size beds on a mezzanine above a living room with a long table.',
          '長テーブルのあるリビングの上、ロフトにキングサイズベッド2台。',
          '夹层上有两张特大床，下方是带长桌的客厅。',
          '夾層上有兩張特大床，下方是附長桌的客廳。',
          '긴 테이블이 있는 거실 위 복층에 킹사이즈 침대 2개.',
        ),
        kingBeds: 2,
        singleBeds: 0,
        maxGuests: 4,
        sizeSqm: 68,
        nightlyRateYen: 34_000,
        total: 1,
        amenityCodes: ['kitchen', 'washer_dryer', 'bathtub'],
        photo: {
          file: 'grand-loft.jpg',
          alt: t(
            'Mezzanine with two king beds',
            'キングベッド2台のロフト',
            '有两张特大床的夹层',
            '有兩張特大床的夾層',
            '킹 침대 2개가 있는 복층',
          ),
        },
      },
      superior_queen: {
        name: t('Superior Queen', 'スーペリアクイーン', '高级大床房', '高級大床房', '슈피리어 퀸'),
        description: t(
          'A queen bed and a reading nook with local pottery.',
          'クイーンベッドと、やちむんを飾った読書スペース。',
          '一张大床和摆放当地陶器的阅读角。',
          '一張大床和擺放當地陶器的閱讀角。',
          '퀸 침대와 현지 도자기로 꾸민 독서 공간.',
        ),
        queenBeds: 1,
        singleBeds: 0,
        maxGuests: 2,
        sizeSqm: 40,
        nightlyRateYen: 21_000,
        total: 3,
        amenityCodes: ['kitchen', 'bathtub'],
        photo: {
          file: 'superior-queen.jpg',
          alt: t(
            'Queen bed beside a pottery shelf',
            '焼き物の棚の隣のクイーンベッド',
            '陶器架旁的大床',
            '陶器架旁的大床',
            '도자기 선반 옆의 퀸 침대',
          ),
        },
      },
      standard_twin: {
        name: t('Standard Twin', 'スタンダードツイン', '标准双床房', '標準雙床房', '스탠다드 트윈'),
        description: t(
          'Two single beds and a compact kitchen, close to the monorail.',
          'シングルベッド2台とコンパクトキッチン。モノレール駅の近く。',
          '两张单人床和小厨房，靠近单轨电车站。',
          '兩張單人床和小廚房，靠近單軌電車站。',
          '싱글 침대 2개와 소형 주방, 모노레일역 근처.',
        ),
        maxGuests: 2,
        sizeSqm: 30,
        nightlyRateYen: 15_000,
        total: 6,
        amenityCodes: ['kitchen'],
        photo: {
          file: 'standard-twin.jpg',
          alt: t(
            'Twin room with a city view',
            '街を望むツインルーム',
            '可看城市景色的双床房',
            '可看城市景色的雙床房',
            '도시 전망의 트윈룸',
          ),
        },
      },
    },
    policy: {
      code: 'flex7d',
      name: t(
        'Free cancellation until 7 days before check-in',
        'チェックイン7日前までキャンセル無料',
        '入住前7天可免费取消',
        '入住前7天可免費取消',
        '체크인 7일 전까지 무료 취소',
      ),
      rules: [
        { hoursBeforeCheckIn: 168, chargeBasisPoints: 0 },
        { hoursBeforeCheckIn: 72, chargeBasisPoints: 3000 },
        { hoursBeforeCheckIn: 24, chargeBasisPoints: 5000 },
      ],
    },
    fees: [{ code: 'cleaning', name: CLEANING, kind: 'per_stay', amountYen: 3_300, taxable: true }],
    amenityCodes: ['kitchen', 'washer_dryer', 'wifi', 'bathtub'],
    photos: [
      {
        file: 'cover.jpg',
        alt: t(
          'Lanterns over a stone lane at night',
          '夜の石畳を照らすランタン',
          '夜晚石板路上的灯笼',
          '夜晚石板路上的燈籠',
          '밤의 돌길을 밝히는 등불',
        ),
      },
      {
        file: 'loft.jpg',
        alt: t(
          'Friends talking under a high ceiling',
          '高い天井の下で語らう友人たち',
          '朋友们在挑高天花板下聊天',
          '朋友們在挑高天花板下聊天',
          '높은 천장 아래에서 이야기하는 친구들',
        ),
      },
    ],
    nearby: [
      {
        code: 'supermarket',
        kind: 'supermarket',
        name: SUPERMARKET,
        latitude: 26.2135,
        longitude: 127.688,
        minutes: 3,
        mode: 'on_foot',
      },
      {
        code: 'kokusai_street',
        kind: 'shopping',
        name: t('Kokusai Street', '国際通り', '国际通', '國際通', '국제거리'),
        latitude: 26.215,
        longitude: 127.687,
        minutes: 6,
        mode: 'on_foot',
      },
      {
        code: 'tsuboya_pottery_street',
        kind: 'culture',
        name: t(
          'Tsuboya Pottery Street',
          '壺屋やちむん通り',
          '壶屋陶器街',
          '壺屋陶器街',
          '쓰보야 도자기 거리',
        ),
        latitude: 26.2125,
        longitude: 127.6905,
        minutes: 8,
        mode: 'on_foot',
      },
      {
        code: 'naha_airport',
        kind: 'airport',
        name: NAHA_AIRPORT,
        latitude: 26.206,
        longitude: 127.646,
        minutes: 20,
        mode: 'drive',
      },
    ],
    reviews: [
      {
        locale: 'ja',
        rating: 9,
        title: '国際通りまですぐ',
        body: '観光にも食事にも便利な立地。ロフトの天井が高くて開放的でした。',
        author: 'けんた',
        country: 'JP',
      },
      {
        locale: 'en',
        rating: 8,
        title: 'Stylish loft in the old town',
        body: 'Lovely pottery shops nearby and a comfortable bed. Quiet at night.',
        author: 'Sophie',
        country: 'GB',
      },
      {
        locale: 'ko',
        rating: 9,
        title: '위치가 정말 좋아요',
        body: '공항에서 가깝고 국제거리까지 금방이에요. 직원분들도 친절했어요.',
        author: '현우',
        country: 'KR',
      },
      {
        locale: 'zh-TW',
        rating: 10,
        title: '很有質感的住宿',
        body: '房間乾淨又有設計感，附近的陶器街很好逛。',
        author: '佳穎',
        country: 'TW',
      },
      {
        locale: 'zh-CN',
        rating: 8,
        title: '性价比不错',
        body: '交通方便，房间不算大但很整洁，适合两个人住。',
        author: '浩然',
        country: 'CN',
      },
    ],
  },
  {
    n: 3,
    slug: 'miyako-reef-house',
    region: MIYAKO,
    area: {
      code: 'miyakojima',
      name: t('Miyakojima', '宮古島市', '宫古岛市', '宮古島市', '미야코지마'),
      sortOrder: 0,
    },
    property: {
      name: t(
        'Miyako Reef House',
        '宮古リーフハウス',
        '宫古珊瑚礁之家',
        '宮古珊瑚礁之家',
        '미야코 리프 하우스',
      ),
      tagline: t(
        'Island suites for slow days by turquoise water',
        'エメラルドの海辺でゆったり過ごすアイランドスイート',
        '在碧蓝海边慢享时光的海岛套房',
        '在碧藍海邊慢享時光的海島套房',
        '청록빛 바다 곁에서 여유롭게 머무는 아일랜드 스위트',
      ),
      description: t(
        'Suites with terraces and kitchens on Miyako Island, a short drive from white-sand beaches.',
        '白い砂浜まで車ですぐ。テラスとキッチン付きの宮古島のスイート。',
        '宫古岛上带露台和厨房的套房，开车很快就到白沙滩。',
        '宮古島上附露台和廚房的套房，開車很快就到白沙灘。',
        '하얀 모래 해변까지 차로 금방인, 테라스와 주방을 갖춘 미야코섬의 스위트.',
      ),
      postalCode: '906-0013',
      prefecture: '沖縄県',
      municipality: '宮古島市',
      streetAddress: '平良下里0-12',
      building: null,
      romanizedAddress: '0-12 Shimozato, Hirara, Miyakojima, Okinawa 906-0013',
      latitude: 24.805,
      longitude: 125.281,
      checkInTime: '15:00',
      checkOutTime: '11:00',
    },
    tiers: [
      { code: 'reef_villa', kind: 'suite', name: REEF_VILLA },
      {
        code: 'ocean_suite',
        kind: 'suite',
        name: t('Ocean Suite', 'オーシャンスイート', '海景套房', '海景套房', '오션 스위트'),
      },
      {
        code: 'deluxe_twin',
        kind: 'deluxe',
        name: t('Deluxe Twin', 'デラックスツイン', '豪华双床房', '豪華雙床房', '디럭스 트윈'),
      },
    ],
    rooms: {
      reef_villa: {
        name: t(
          'Reef Villa with Terrace',
          'テラス付きリーフヴィラ',
          '带露台的珊瑚礁别墅',
          '附露台的珊瑚礁別墅',
          '테라스 리프 빌라',
        ),
        description: t(
          'Two king-size beds and a terrace with an outdoor table above the reef.',
          'キングサイズベッド2台と、リーフを見下ろすテラス席。',
          '两张特大床，以及俯瞰珊瑚礁的露台餐桌。',
          '兩張特大床，以及俯瞰珊瑚礁的露台餐桌。',
          '킹사이즈 침대 2개와 산호초가 내려다보이는 테라스 테이블.',
        ),
        kingBeds: 2,
        singleBeds: 0,
        maxGuests: 4,
        sizeSqm: 90,
        nightlyRateYen: 48_000,
        total: 1,
        amenityCodes: ['kitchen', 'washer_dryer', 'balcony', 'ocean_view', 'bathtub'],
        photo: {
          file: 'reef-villa.jpg',
          alt: t(
            'Terrace above turquoise water',
            'エメラルドの海を望むテラス',
            '俯瞰碧蓝海水的露台',
            '俯瞰碧藍海水的露台',
            '청록빛 바다가 보이는 테라스',
          ),
        },
      },
      ocean_suite: {
        name: t('Ocean Suite', 'オーシャンスイート', '海景套房', '海景套房', '오션 스위트'),
        description: t(
          'A queen bed, two singles and a sofa by a window onto the sea.',
          'クイーンベッド1台、シングルベッド2台、海を望む窓辺のソファ。',
          '一张大床、两张单人床和临海窗边的沙发。',
          '一張大床、兩張單人床和臨海窗邊的沙發。',
          '퀸 침대 1개, 싱글 침대 2개, 바다가 보이는 창가 소파.',
        ),
        queenBeds: 1,
        singleBeds: 2,
        maxGuests: 5,
        sizeSqm: 75,
        nightlyRateYen: 39_000,
        total: 2,
        amenityCodes: ['kitchen', 'washer_dryer', 'ocean_view'],
        photo: {
          file: 'ocean-suite.jpg',
          alt: t(
            'Sofa by a window onto the sea',
            '海を望む窓辺のソファ',
            '临海窗边的沙发',
            '臨海窗邊的沙發',
            '바다가 보이는 창가 소파',
          ),
        },
      },
      deluxe_twin: {
        name: t('Deluxe Twin', 'デラックスツイン', '豪华双床房', '豪華雙床房', '디럭스 트윈'),
        description: t(
          'Two single beds, a sofa bed and a kitchenette opening onto the garden.',
          'シングルベッド2台とソファベッド、庭に面したミニキッチン。',
          '两张单人床、一张沙发床和面向花园的小厨房。',
          '兩張單人床、一張沙發床和面向花園的小廚房。',
          '싱글 침대 2개, 소파베드, 정원으로 이어지는 간이 주방.',
        ),
        sofaBeds: 1,
        maxGuests: 3,
        sizeSqm: 45,
        nightlyRateYen: 27_000,
        total: 3,
        amenityCodes: ['kitchen'],
        photo: {
          file: 'deluxe-twin.jpg',
          alt: t(
            'Twin beds with a garden view',
            '庭を望むツインベッド',
            '可看花园的双床',
            '可看花園的雙床',
            '정원이 보이는 트윈 침대',
          ),
        },
      },
    },
    policy: {
      code: 'flex72',
      name: t(
        'Free cancellation until 72 hours before check-in',
        'チェックイン72時間前までキャンセル無料',
        '入住前72小时可免费取消',
        '入住前72小時可免費取消',
        '체크인 72시간 전까지 무료 취소',
      ),
      rules: [
        { hoursBeforeCheckIn: 72, chargeBasisPoints: 0 },
        { hoursBeforeCheckIn: 24, chargeBasisPoints: 5000 },
      ],
    },
    fees: [
      { code: 'cleaning', name: CLEANING, kind: 'per_stay', amountYen: 4_400, taxable: true },
      {
        code: 'beach_kit',
        name: t(
          'Beach kit (per guest per night)',
          'ビーチキット（1名1泊あたり）',
          '海滩套装（每人每晚）',
          '海灘套組（每人每晚）',
          '비치 키트 (1인 1박당)',
        ),
        kind: 'per_guest_night',
        amountYen: 300,
        taxable: true,
      },
    ],
    amenityCodes: ['kitchen', 'washer_dryer', 'balcony', 'free_parking', 'wifi', 'ocean_view'],
    photos: [
      {
        file: 'cover.jpg',
        alt: t(
          'White sand and shallow turquoise water',
          '白い砂浜とエメラルドの浅瀬',
          '白沙与清浅的碧蓝海水',
          '白沙與清淺的碧藍海水',
          '하얀 모래와 얕은 청록빛 바다',
        ),
      },
      {
        file: 'terrace.jpg',
        alt: t(
          'Friends on the terrace at dusk',
          '夕暮れのテラスで過ごす友人たち',
          '黄昏时在露台上的朋友们',
          '黃昏時在露台上的朋友們',
          '해 질 녘 테라스의 친구들',
        ),
      },
    ],
    nearby: [
      {
        code: 'supermarket',
        kind: 'supermarket',
        name: SUPERMARKET,
        latitude: 24.8045,
        longitude: 125.2825,
        minutes: 5,
        mode: 'on_foot',
      },
      {
        code: 'maehama_beach',
        kind: 'beach',
        name: t(
          'Maehama Beach',
          '与那覇前浜ビーチ',
          '与那霸前滨海滩',
          '與那霸前濱海灘',
          '마에하마 비치',
        ),
        latitude: 24.733,
        longitude: 125.262,
        minutes: 15,
        mode: 'drive',
      },
      {
        code: 'miyako_airport',
        kind: 'airport',
        name: t('Miyako Airport', '宮古空港', '宫古机场', '宮古機場', '미야코 공항'),
        latitude: 24.7828,
        longitude: 125.295,
        minutes: 12,
        mode: 'drive',
      },
    ],
    reviews: [
      {
        locale: 'ko',
        rating: 10,
        title: '바다색이 환상적이에요',
        body: '스위트룸이 넓고 테라스에서 보는 바다가 정말 아름다웠어요.',
        author: '서연',
        country: 'KR',
      },
      {
        locale: 'zh-CN',
        rating: 10,
        title: '海岛度假首选',
        body: '房间宽敞明亮，开车去前滨海滩很近，非常适合家庭。',
        author: '雨桐',
        country: 'CN',
      },
      {
        locale: 'en',
        rating: 9,
        title: 'Quiet island days',
        body: 'Spacious suite, a good kitchen and a short drive to stunning beaches. We would come back.',
        author: 'Hannah',
        country: 'US',
      },
      {
        locale: 'ja',
        rating: 9,
        title: 'ゆったりした島時間',
        body: '空港から近く、部屋も清潔でした。夕日がきれいです。',
        author: 'まさと',
        country: 'JP',
      },
      {
        locale: 'zh-TW',
        rating: 10,
        title: '全家都很喜歡',
        body: '房間很大，小朋友玩得很開心，下次還想再來。',
        author: '冠廷',
        country: 'TW',
      },
    ],
  },
];

const GUESTS: Record<string, BookingFixtureInput['guest']> = {
  lin: {
    email: 'lin.meiling@example.com',
    givenName: '美玲',
    familyName: '林',
    givenNameLatin: 'Meiling',
    familyNameLatin: 'Lin',
    phoneE164: '+886912345678',
    phoneCountry: 'TW',
    locale: 'zh-TW',
  },
  kim: {
    email: 'minjun.kim@example.com',
    givenName: '민준',
    familyName: '김',
    givenNameLatin: 'Minjun',
    familyNameLatin: 'Kim',
    phoneE164: '+821012345678',
    phoneCountry: 'KR',
    locale: 'ko',
  },
  wang: {
    email: 'wang.xiaoming@example.com',
    givenName: '小明',
    familyName: '王',
    givenNameLatin: 'Xiaoming',
    familyNameLatin: 'Wang',
    phoneE164: '+8613800138000',
    phoneCountry: 'CN',
    locale: 'zh-CN',
  },
  yamada: {
    email: 'hanako.yamada@example.com',
    givenName: '花子',
    familyName: '山田',
    givenNameLatin: 'Hanako',
    familyNameLatin: 'Yamada',
    phoneE164: '+819012345678',
    phoneCountry: 'JP',
    locale: 'ja',
  },
  wilson: {
    email: 'emma.wilson@example.com',
    givenName: 'Emma',
    familyName: 'Wilson',
    givenNameLatin: 'Emma',
    familyNameLatin: 'Wilson',
    phoneE164: '+14155550123',
    phoneCountry: 'US',
    locale: 'en',
  },
};

function buildProperty(plan: PropertyPlan): PropertyFixture {
  const base = buildPropertyFixture({
    n: plan.n,
    slug: plan.slug,
    region: plan.region,
    area: plan.area,
    tiers: plan.tiers,
    rules: plan.policy.rules,
    property: plan.property,
    roomTypes: Object.fromEntries(
      Object.entries(plan.rooms).map(
        ([tier, { total: _t, amenityCodes: _a, photo: _p, ...room }]) => [tier, room],
      ),
    ),
  });
  return {
    ...base,
    policy: { ...base.policy, code: plan.policy.code, name: plan.policy.name },
    ratePlans: base.ratePlans.map((ratePlan) => ({
      ...ratePlan,
      name: ratePlan.refundable ? FLEXIBLE : NON_REFUNDABLE,
    })),
    fees: plan.fees.map((fee, index) => ({ id: fixtureId('fee', plan.n * 1000 + index), ...fee })),
  };
}

interface Booked {
  n: number;
  plan: number;
  tier: string;
  refundable: boolean;
  stay: Stay;
  occupancy: Occupancy;
  guest: keyof typeof GUESTS;
  method: PaymentMethod;
  /** Before the clock's now. */
  confirmedHoursAgo: number;
}

/**
 * Deterministic demo data relative to today (Asia/Tokyo): several properties, each with its own tier
 * ladder and top tier (Double King, Grand Loft, Reef Villa), in more than one region and area,
 * amenities, photo metadata, nearby places, SAMPLE reviews, inventory that includes same-day rooms,
 * fully booked nights and stays across the next 29 February inside the booking horizon. Built only from the /testing
 * fixture builders and inserters, which a site's own seed uses the same way.
 */
export function buildDemoSeed(options: DemoSeedOptions): DemoSeed {
  const now = options.clock.now();
  const horizon = options.bookingHorizonDays ?? DEFAULT_SETTINGS.bookingHorizonDays;
  const today = todayInHotelZone(now);
  const day = (offset: number) => addDays(today, offset);
  const nextLeap = nextLeapDay(today);
  const leapDay = compareIsoDates(nextLeap, day(horizon)) <= 0 ? nextLeap : null;
  const leapStay: Stay | null = leapDay
    ? {
        checkIn: compareIsoDates(addDays(leapDay, -1), today) < 0 ? today : addDays(leapDay, -1),
        checkOut: addDays(leapDay, 1),
      }
    : null;
  // Inventory runs past the last check-in date by a maximum stay.
  const inventoryEnd = day(horizon + DEFAULT_SETTINGS.maxStayNights + 1);
  const properties = PLANS.map(buildProperty);
  const roomOf = (planIndex: number, tier: string) => {
    const fixture = properties[planIndex] as PropertyFixture;
    const tierId = fixture.tiers.find((entry) => entry.code === tier)?.id;
    const roomType = fixture.roomTypes.find((entry) => entry.tierId === tierId);
    if (!roomType) throw new Error(`no room type for ${tier}`);
    return { fixture, roomType };
  };
  const ratePlanOf = (planIndex: number, tier: string, refundable: boolean) => {
    const { fixture, roomType } = roomOf(planIndex, tier);
    const ratePlan = fixture.ratePlans.find(
      (entry) => entry.roomTypeId === roomType.id && entry.refundable === refundable,
    );
    if (!ratePlan) throw new Error(`no rate plan for ${tier}`);
    return ratePlan;
  };

  const inventory: InventoryRange[] = PLANS.flatMap((plan, planIndex) =>
    Object.entries(plan.rooms).flatMap(([tier, room]): InventoryRange[] => {
      const { roomType } = roomOf(planIndex, tier);
      if (plan.slug === 'naha-lantern-lofts' && tier === 'superior_queen') {
        // Closed for upkeep for three nights a month out.
        return [
          { roomTypeId: roomType.id, from: today, to: day(30), total: room.total },
          {
            roomTypeId: roomType.id,
            from: day(30),
            to: day(33),
            total: room.total,
            stopSell: true,
          },
          { roomTypeId: roomType.id, from: day(33), to: inventoryEnd, total: room.total },
        ];
      }
      return [{ roomTypeId: roomType.id, from: today, to: inventoryEnd, total: room.total }];
    }),
  );

  const content: PropertyContentFixture[] = PLANS.map((plan, planIndex) => {
    const fixture = properties[planIndex] as PropertyFixture;
    const photoSrc = (file: string) => `/demo/photos/${plan.slug}/${file}`;
    const roomEntries = Object.entries(plan.rooms).map(([tier, room]) => ({
      roomType: roomOf(planIndex, tier).roomType,
      room,
    }));
    const photos: PhotoFixture[] = [
      ...plan.photos.map((photo, index) => ({
        id: fixtureId('photo', plan.n * 100 + index),
        src: photoSrc(photo.file),
        width: 1600,
        height: 1067,
        alt: photo.alt,
        sortOrder: index,
      })),
      ...roomEntries.map(({ roomType, room }, index) => ({
        id: fixtureId('photo', plan.n * 100 + 50 + index),
        roomTypeId: roomType.id,
        src: photoSrc(room.photo.file),
        width: 1600,
        height: 1067,
        alt: room.photo.alt,
        sortOrder: 0,
      })),
    ];
    const rateDays: RateDayFixture[] = [];
    if (planIndex === 0) {
      const flexDoubleKing = ratePlanOf(0, 'double_king', true);
      rateDays.push({ ratePlanId: flexDoubleKing.id, date: day(14), nightlyRateYen: 46_000 });
      if (leapDay && compareIsoDates(leapDay, day(14)) !== 0) {
        rateDays.push({ ratePlanId: flexDoubleKing.id, date: leapDay, nightlyRateYen: 52_000 });
      }
    }
    return {
      propertyId: fixture.property.id,
      amenityCodes: plan.amenityCodes,
      roomTypeAmenityCodes: Object.fromEntries(
        roomEntries.map(({ roomType, room }) => [roomType.id, room.amenityCodes]),
      ),
      photos,
      reviews: plan.reviews.map((review, index) => ({
        id: fixtureId('review', plan.n * 100 + index),
        source: 'sample',
        rating: review.rating,
        locale: review.locale,
        title: review.title,
        body: review.body,
        bodyTranslations: review.translations ?? null,
        authorDisplayName: review.author,
        authorCountry: review.country,
        stayedOn: day(-(17 + index * 9)),
        publishedAt: hotelLocalToInstant(day(-(12 + index * 9)), '12:00'),
      })),
      nearby: plan.nearby.map((place, index) => ({
        ...place,
        id: fixtureId('nearby', plan.n * 100 + index),
        sortOrder: index,
      })),
      rateDays,
    };
  });

  const stay = (from: number, nights: number): Stay => ({
    checkIn: day(from),
    checkOut: day(from + nights),
  });
  const booked: Booked[] = [
    // Chatan's two Double King rooms, both taken for three nights.
    {
      n: 1,
      plan: 0,
      tier: 'double_king',
      refundable: true,
      stay: stay(10, 3),
      occupancy: { adults: 4, children: 1, rooms: 1 },
      guest: 'lin',
      method: 'card',
      confirmedHoursAgo: 24 * 20,
    },
    {
      n: 2,
      plan: 0,
      tier: 'double_king',
      refundable: false,
      stay: stay(10, 3),
      occupancy: { adults: 2, children: 2, rooms: 1 },
      guest: 'kim',
      method: 'kakao_pay',
      confirmedHoursAgo: 24 * 12,
    },
    // Miyako sold out: every room of every type for two nights.
    {
      n: 3,
      plan: 2,
      tier: 'reef_villa',
      refundable: true,
      stay: stay(20, 2),
      occupancy: { adults: 4, children: 0, rooms: 1 },
      guest: 'wang',
      method: 'alipay',
      confirmedHoursAgo: 24 * 9,
    },
    {
      n: 4,
      plan: 2,
      tier: 'ocean_suite',
      refundable: true,
      stay: stay(20, 2),
      occupancy: { adults: 6, children: 2, rooms: 2 },
      guest: 'wang',
      method: 'wechat_pay',
      confirmedHoursAgo: 24 * 9,
    },
    {
      n: 5,
      plan: 2,
      tier: 'deluxe_twin',
      refundable: false,
      stay: stay(20, 2),
      occupancy: { adults: 6, children: 0, rooms: 3 },
      guest: 'yamada',
      method: 'card',
      confirmedHoursAgo: 24 * 7,
    },
    // A guest arriving today.
    {
      n: 6,
      plan: 1,
      tier: 'standard_twin',
      refundable: true,
      stay: stay(0, 2),
      occupancy: { adults: 2, children: 0, rooms: 1 },
      guest: 'wilson',
      method: 'card',
      confirmedHoursAgo: 3,
    },
  ];
  if (leapStay) {
    booked.push({
      n: 7,
      plan: 0,
      tier: 'deluxe_double',
      refundable: true,
      stay: leapStay,
      occupancy: { adults: 2, children: 0, rooms: 1 },
      guest: 'yamada',
      method: 'card',
      confirmedHoursAgo: 24 * 30,
    });
  }
  const bookings: DemoBooking[] = booked.map((entry) => {
    const { fixture, roomType } = roomOf(entry.plan, entry.tier);
    return {
      n: entry.n,
      propertyId: fixture.property.id,
      roomTypeId: roomType.id,
      ratePlanId: ratePlanOf(entry.plan, entry.tier, entry.refundable).id,
      stay: entry.stay,
      occupancy: entry.occupancy,
      guest: GUESTS[entry.guest] as BookingFixtureInput['guest'],
      reference: `SEED${String(entry.n).padStart(6, '0')}`,
      paymentMethod: entry.method,
      confirmedAt: new Date(now.getTime() - entry.confirmedHoursAgo * 3_600_000),
    };
  });
  const fullyBooked = [
    { plan: 0, tier: 'double_king', stay: stay(10, 3) },
    { plan: 2, tier: 'reef_villa', stay: stay(20, 2) },
    { plan: 2, tier: 'ocean_suite', stay: stay(20, 2) },
    { plan: 2, tier: 'deluxe_twin', stay: stay(20, 2) },
  ].map(({ plan, tier, stay }) => {
    const { fixture, roomType } = roomOf(plan, tier);
    return { propertyId: fixture.property.id, roomTypeId: roomType.id, stay };
  });

  // A copy, so a caller that edits its seed never changes the next one.
  return structuredClone({
    today,
    leapDay,
    properties,
    amenities: AMENITIES,
    content,
    inventory,
    bookings,
    fullyBooked,
    leapStay,
  });
}

/** Writes buildDemoSeed into an empty database. Refuses (CONFLICT) if properties already exist. */
export async function seedDemoData(db: HotelDb, options: DemoSeedOptions): Promise<DemoSeed> {
  const { existing } = await db.orm.public.Property.aggregate((aggregate) => ({
    existing: aggregate.count(),
  }));
  if (existing > 0) {
    throw new HotelError('CONFLICT', 'The database already has properties', {
      properties: existing,
    });
  }
  const seed = buildDemoSeed(options);
  await db.transaction(async (tx) => {
    for (const property of seed.properties) await insertPropertyFixture(tx, property);
    await insertAmenities(tx, seed.amenities);
    for (const content of seed.content) await insertPropertyContent(tx, content);
    await insertInventory(tx, seed.inventory);
  });
  for (const booking of seed.bookings) {
    const fixture = seed.properties.find((entry) => entry.property.id === booking.propertyId);
    const ratePlan = fixture?.ratePlans.find((entry) => entry.id === booking.ratePlanId);
    if (!fixture || !ratePlan) throw new Error(`unknown rate plan ${booking.ratePlanId}`);
    const quote = await quoteRatePlan(db, {
      ratePlanId: booking.ratePlanId,
      stay: booking.stay,
      occupancy: booking.occupancy,
    });
    const snapshot = buildPolicySnapshot({
      refundable: ratePlan.refundable,
      policyCode: ratePlan.refundable ? fixture.policy.code : null,
      rules: ratePlan.refundable ? fixture.policy.rules : [],
      checkIn: booking.stay.checkIn,
      checkInTime: fixture.property.checkInTime,
    });
    await insertBookingFixture(db, {
      ...booking,
      quote,
      policy: { snapshot, text: renderPolicyText(snapshot, booking.guest.locale) },
    });
  }
  return seed;
}
